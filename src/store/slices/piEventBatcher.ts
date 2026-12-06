import type { StoreApi } from 'zustand';
import type { PiToolCall } from '../../types/ipc';
import type { ChatMessage, WorkspaceState } from './types';

const pendingDeltas = new Map<string, string>();
const pendingToolCalls = new Map<string, PiToolCall[]>();
const pendingToolResults = new Map<
  string,
  Map<string, { result_json: string; status: string }>
>();
const pendingSubagentStatuses = new Map<string, { status: string; detail?: string }>();
let piEventRafId: number | null = null;
let piBatchScheduled = false;
let piBatchEpoch = 0;

function findTurnIndex(
  messages: ChatMessage[],
  turnIndexMap: Map<string, number> | null,
  turnId: string
): { idx: number; map: Map<string, number> | null } {
  if (messages.length > 0 && messages[messages.length - 1].id === turnId) {
    return { idx: messages.length - 1, map: turnIndexMap };
  }
  let map = turnIndexMap;
  if (!map) {
    map = new Map<string, number>();
    for (let i = 0; i < messages.length; i += 1) {
      map.set(messages[i].id, i);
    }
  }
  return { idx: map.get(turnId) ?? -1, map };
}

export function isPiBatchScheduled(): boolean {
  return piBatchScheduled;
}

export function queuePiDelta(turnId: string, delta: string): void {
  pendingDeltas.set(turnId, (pendingDeltas.get(turnId) ?? '') + delta);
}

export function queuePiToolCall(turnId: string, toolCall: PiToolCall): void {
  let list = pendingToolCalls.get(turnId);
  if (!list) {
    list = [];
    pendingToolCalls.set(turnId, list);
  }
  list.push(toolCall);
}

export function queuePiToolResult(
  turnId: string,
  toolId: string,
  resultJson: string,
  status: string
): void {
  let turnResults = pendingToolResults.get(turnId);
  if (!turnResults) {
    turnResults = new Map();
    pendingToolResults.set(turnId, turnResults);
  }
  turnResults.set(toolId, { result_json: resultJson, status });
}

export function queuePiSubagentStatus(
  subagent: string,
  info: { status: string; detail?: string }
): void {
  pendingSubagentStatuses.set(subagent, info);
}

export function cancelScheduledPiBatch(): void {
  if (
    piEventRafId !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(piEventRafId);
  }
  piEventRafId = null;
  piBatchScheduled = false;
  piBatchEpoch += 1;
}

export function clearPendingPiEvents(): void {
  pendingDeltas.clear();
  pendingToolCalls.clear();
  pendingToolResults.clear();
  pendingSubagentStatuses.clear();
  cancelScheduledPiBatch();
}

export function flushPendingPiEvents(set: StoreApi<WorkspaceState>['setState']): void {
  cancelScheduledPiBatch();

  if (
    pendingDeltas.size === 0 &&
    pendingToolCalls.size === 0 &&
    pendingToolResults.size === 0 &&
    pendingSubagentStatuses.size === 0
  ) {
    return;
  }

  const deltas = pendingDeltas.size > 0 ? Array.from(pendingDeltas.entries()) : null;
  const toolCalls = pendingToolCalls.size > 0 ? Array.from(pendingToolCalls.entries()) : null;
  const toolResults = pendingToolResults.size > 0 ? Array.from(pendingToolResults.entries()) : null;
  const subagents =
    pendingSubagentStatuses.size > 0 ? Array.from(pendingSubagentStatuses.entries()) : null;

  pendingDeltas.clear();
  pendingToolCalls.clear();
  pendingToolResults.clear();
  pendingSubagentStatuses.clear();

  set((state) => {
    const patch: Partial<WorkspaceState> = {};

    if (deltas || toolCalls || toolResults) {
      const updated = [...state.chatMessages];
      let turnIndexMap: Map<string, number> | null = null;
      let lastTurnId = state.activeTurnId;
      const nowIso = new Date().toISOString();

      if (deltas) {
        for (const [turnId, deltaText] of deltas) {
          lastTurnId = turnId;
          const found = findTurnIndex(updated, turnIndexMap, turnId);
          turnIndexMap = found.map;
          if (found.idx >= 0) {
            updated[found.idx] = {
              ...updated[found.idx],
              text: updated[found.idx].text + deltaText,
            };
          } else {
            updated.push({
              id: turnId,
              role: 'assistant',
              text: deltaText,
              timestamp: nowIso,
            });
            turnIndexMap?.set(turnId, updated.length - 1);
          }
        }
        patch.activeTurnId = lastTurnId;
      }

      if (toolCalls) {
        for (const [turnId, calls] of toolCalls) {
          const found = findTurnIndex(updated, turnIndexMap, turnId);
          turnIndexMap = found.map;
          if (found.idx >= 0) {
            const existingCalls = updated[found.idx].tool_calls ?? [];
            updated[found.idx] = {
              ...updated[found.idx],
              tool_calls: [...existingCalls, ...calls],
            };
          } else {
            updated.push({
              id: turnId,
              role: 'assistant',
              text: '',
              timestamp: nowIso,
              tool_calls: [...calls],
            });
            turnIndexMap?.set(turnId, updated.length - 1);
          }
        }
      }

      if (toolResults) {
        for (const [turnId, resultsMap] of toolResults) {
          const found = findTurnIndex(updated, turnIndexMap, turnId);
          turnIndexMap = found.map;
          if (found.idx < 0) continue;
          const existingCalls = updated[found.idx].tool_calls;
          if (!existingCalls || existingCalls.length === 0) continue;
          let nextCalls: PiToolCall[] | null = null;
          for (let j = 0; j < existingCalls.length; j += 1) {
            const tc = existingCalls[j];
            const res = resultsMap.get(tc.id);
            if (res) {
              if (!nextCalls) {
                nextCalls = [...existingCalls];
              }
              nextCalls[j] = {
                ...tc,
                result_json: res.result_json,
                status: res.status,
              };
            }
          }
          if (nextCalls) {
            updated[found.idx] = {
              ...updated[found.idx],
              tool_calls: nextCalls,
            };
          }
        }
      }

      patch.chatMessages = updated;
    }

    if (subagents) {
      const nextStatuses = { ...state.subagentStatuses };
      for (const [subagent, info] of subagents) {
        nextStatuses[subagent] = info;
      }
      patch.subagentStatuses = nextStatuses;
    }

    return patch;
  });
}

export function schedulePiEventFlush(set: StoreApi<WorkspaceState>['setState']): void {
  if (piBatchScheduled) return;
  piBatchScheduled = true;
  const epoch = piBatchEpoch;
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    piEventRafId = window.requestAnimationFrame(() => {
      piEventRafId = null;
      if (epoch !== piBatchEpoch) return;
      flushPendingPiEvents(set);
    });
  } else {
    queueMicrotask(() => {
      if (epoch !== piBatchEpoch) return;
      flushPendingPiEvents(set);
    });
  }
}
