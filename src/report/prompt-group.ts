export interface PromptGroupInput {
  sessionID: string;
  assistantMessageID: string;
  stepKey: string;
  promptKey?: string | null;
  at?: number;
  /**
   * True only when the runtime/correlator explicitly reported no owner. An
   * absent `promptKey` is legacy/unknown data and keeps the historical grouped
   * presentation; it is not silently relabelled as an unattributed step.
   */
  unattributed?: boolean;
}
export interface PromptGroup<T extends PromptGroupInput> {
  sessionID: string;
  promptKey: string | null | undefined;
  unattributed: boolean;
  steps: T[];
}
export function groupStepsByPrompt<T extends PromptGroupInput>(steps: readonly T[]): PromptGroup<T>[] {
  const groups = new Map<string, PromptGroup<T>>();
  const order: string[] = [];
  for (const step of steps) {
    const hasIdentity = typeof step.promptKey === "string" && step.promptKey.length > 0;
    // A bare `promptKey: null` is legacy/unknown data and keeps historical
    // numbering. Only an explicit unbound marker moves a step to the separate
    // section; the correlator supplies that marker through a closed basis code.
    const unattributed = step.unattributed === true;
    const key = hasIdentity && !unattributed
      ? step.sessionID + "|" + step.promptKey
      : step.sessionID + "|__step__" + step.stepKey;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        sessionID: step.sessionID,
        promptKey: unattributed ? null : step.promptKey,
        unattributed,
        steps: [],
      };
      groups.set(key, group);
      order.push(key);
    }
    group.steps.push(step);
  }
  for (const key of order) {
    const g = groups.get(key)!;
    g.steps.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.stepKey.localeCompare(b.stepKey));
  }
  return order.map((k) => groups.get(k)!);
}
