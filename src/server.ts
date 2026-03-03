import { createWorkersAI } from "workers-ai-provider";
import { routeAgentRequest, callable, type Schedule } from "agents";
import { getSchedulePrompt, scheduleSchema } from "agents/schedule";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import {
  streamText,
  convertToModelMessages,
  pruneMessages,
  tool,
  stepCountIs
} from "ai";
import { z } from "zod";

const USER_REMINDER_PREFIX = "user-reminder:";

type StudyGoal = {
  course: string;
  minutesPerWeek: number;
};

type ChatState = {
  goals: StudyGoal[];
};

type ReminderTask = {
  id: string;
  description: string;
  type: Schedule<string>["type"];
  payload: string;
};

export class ChatAgent extends AIChatAgent<Env, ChatState> {
  initialState: ChatState = {
    goals: []
  };

  // Wait for MCP connections to restore after hibernation before processing messages
  waitForMcpConnections = true;

  onStart() {
    // Configure OAuth popup behavior for MCP servers that require authentication
    this.mcp.configureOAuthCallback({
      customHandler: (result) => {
        if (result.authSuccess) {
          return new Response("<script>window.close();</script>", {
            headers: { "content-type": "text/html" },
            status: 200
          });
        }
        return new Response(
          `Authentication Failed: ${result.authError || "Unknown error"}`,
          { headers: { "content-type": "text/plain" }, status: 400 }
        );
      }
    });
  }

  @callable()
  async addServer(name: string, url: string, host: string) {
    return await this.addMcpServer(name, url, { callbackHost: host });
  }

  @callable()
  async removeServer(serverId: string) {
    await this.removeMcpServer(serverId);
  }

  @callable()
  async setStudyGoal(course: string, minutesPerWeek: number) {
    const goals = [...this.state.goals];

    goals.push({ course, minutesPerWeek });

    this.setState({
      ...this.state,
      goals
    });

    return `Saved study goal for ${course}: ${minutesPerWeek} minutes/week`;
  }

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    const mcpTools = this.mcp.getAITools();
    const workersai = createWorkersAI({ binding: this.env.AI });

    const result = streamText({
      model: workersai("@cf/zai-org/glm-4.7-flash"),
      system: `You are a helpful study assistant. You can help users save study goals, manage study goals, create study plans, get their timezone when needed, run calculations, and schedule tasks.

You MUST check existing study goals before creating new plans.
Use available tools when relevant.
When a user asks to save or update a study goal, use the available study goal tools.

${getSchedulePrompt({ date: new Date() })}

If the user asks to schedule a task, use the schedule tool to schedule the task.`,
      // Prune old tool calls to save tokens on long conversations
      messages: pruneMessages({
        messages: await convertToModelMessages(this.messages),
        toolCalls: "before-last-2-messages"
      }),
      tools: {
        // MCP tools from connected servers
        ...mcpTools,

        // Client-side tool: no execute function — the browser handles it
        getUserTimezone: tool({
          description:
            "Get the user's timezone from their browser. Use this when you need to know the user's local time.",
          inputSchema: z.object({})
        }),

        getStudyGoals: tool({
          description: "Retrieve all saved study goals",
          inputSchema: z.object({}),
          execute: async () => {
            return this.state.goals ?? [];
          }
        }),

        setStudyGoal: tool({
          description: "Save a study goal for a course in minutes per week",
          inputSchema: z.object({
            course: z.string().describe("Course or subject name"),
            minutesPerWeek: z
              .number()
              .int()
              .positive()
              .describe("Target study time per week in minutes")
          }),
          execute: async ({ course, minutesPerWeek }) => {
            return await this.setStudyGoal(course, minutesPerWeek);
          }
        }),

        // Approval tool: requires user confirmation before executing
        calculate: tool({
          description:
            "Perform a math calculation with two numbers. Requires user approval for large numbers.",
          inputSchema: z.object({
            a: z.number().describe("First number"),
            b: z.number().describe("Second number"),
            operator: z
              .enum(["+", "-", "*", "/", "%"])
              .describe("Arithmetic operator")
          }),
          needsApproval: async ({ a, b }) =>
            Math.abs(a) > 1000 || Math.abs(b) > 1000,
          execute: async ({ a, b, operator }) => {
            const ops: Record<string, (x: number, y: number) => number> = {
              "+": (x, y) => x + y,
              "-": (x, y) => x - y,
              "*": (x, y) => x * y,
              "/": (x, y) => x / y,
              "%": (x, y) => x % y
            };
            if (operator === "/" && b === 0) {
              return { error: "Division by zero" };
            }
            return {
              expression: `${a} ${operator} ${b}`,
              result: ops[operator](a, b)
            };
          }
        }),

        scheduleTask: tool({
          description:
            "Schedule a task to be executed at a later time. Use this when the user asks to be reminded or wants something done later.",
          inputSchema: scheduleSchema,
          execute: async ({ when, description }) => {
            if (when.type === "no-schedule") {
              return "Not a valid schedule input";
            }
            const input =
              when.type === "scheduled"
                ? when.date
                : when.type === "delayed"
                  ? when.delayInSeconds
                  : when.type === "cron"
                    ? when.cron
                    : null;
            if (!input) return "Invalid schedule type";
            try {
              this.schedule(
                input,
                "executeTask",
                `${USER_REMINDER_PREFIX}${description}`
              );
              return `Task scheduled: "${description}" (${when.type}: ${input})`;
            } catch (error) {
              return `Error scheduling task: ${error}`;
            }
          }
        }),

        getScheduledTasks: tool({
          description: "List all study reminders that have been scheduled",
          inputSchema: z.object({}),
          execute: async () => {
            const tasks = this.getUserReminderSchedules();
            return tasks.length > 0 ? tasks : "No scheduled study reminders found.";
          }
        }),

        cancelScheduledTask: tool({
          description: "Cancel a scheduled study reminder by its ID",
          inputSchema: z.object({
            taskId: z.string().describe("The ID of the task to cancel")
          }),
          execute: async ({ taskId }) => {
            try {
              const taskExists = this.getUserReminderSchedules().some(
                (task) => task.id === taskId
              );
              if (!taskExists) {
                return `No study reminder found for task ${taskId}.`;
              }
              this.cancelSchedule(taskId);
              return `Task ${taskId} cancelled.`;
            } catch (error) {
              return `Error cancelling task: ${error}`;
            }
          }
        })
      },
      stopWhen: stepCountIs(5),
      abortSignal: options?.abortSignal
    });

    return result.toUIMessageStreamResponse();
  }

  async executeTask(description: string, _task: Schedule<string>) {
    const reminderDescription = description.startsWith(USER_REMINDER_PREFIX)
      ? description.slice(USER_REMINDER_PREFIX.length)
      : description;

    // Do the actual work here (send email, call API, etc.)
    console.log(`Executing scheduled task: ${reminderDescription}`);

    // Notify connected clients via a broadcast event.
    // We use broadcast() instead of saveMessages() to avoid injecting
    // into chat history — that would cause the AI to see the notification
    // as new context and potentially loop.
    this.broadcast(
      JSON.stringify({
        type: "scheduled-task",
        description: reminderDescription,
        timestamp: new Date().toISOString()
      })
    );
  }

  private getUserReminderSchedules(): ReminderTask[] {
    return this.getSchedules()
      .filter((task) => typeof task.payload === "string")
      .filter((task) => task.payload.startsWith(USER_REMINDER_PREFIX))
      .map((task) => ({
        id: task.id,
        description: task.payload.slice(USER_REMINDER_PREFIX.length),
        type: task.type,
        payload: task.payload
      }));
  }
}

export default {
  async fetch(request: Request, env: Env) {
    return (
      (await routeAgentRequest(request, env)) ||
      new Response("Not found", { status: 404 })
    );
  }
} satisfies ExportedHandler<Env>;
