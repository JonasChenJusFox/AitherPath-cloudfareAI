import { tool } from "ai";
import { z } from "zod";
import { getCurrentWeather } from "../../weather/openMeteo";
import { safeToolExecution } from "../toolErrors";
import type { AgentToolContext } from "../types";

export function createWeatherTools(_context: AgentToolContext) {
  return {
    getCurrentWeather: tool({
      description:
        "Get the current weather for a city using the Open-Meteo integration.",
      inputSchema: z
        .object({ city: z.string().trim().min(2).max(100) })
        .strict(),
      execute: async ({ city }) =>
        safeToolExecution(
          () => getCurrentWeather(city),
          "Weather lookup failed. Please try again."
        )
    })
  };
}
