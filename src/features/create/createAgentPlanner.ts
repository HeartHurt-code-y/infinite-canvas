import type { CreateModelOption } from "./useCreateSession";

export function availableAgentPlanners(models: readonly CreateModelOption[]) {
  return models.filter(model => model.operations.includes("text_generation"));
}
