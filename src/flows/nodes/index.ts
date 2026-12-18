// The core's node types (docs/plans/workflow-language.md, "The core node types"), added to NODE_TYPES by the flows
// module.

import type { NodeType } from "../../nodes/types.ts";
import { commandNode } from "./command.ts";
import { emitNode, groupNode, loopNode, mapNode, raceNode, switchNode, waitNode, workflowNode } from "./control.ts";
import { computeNode, textNode } from "./pure.ts";
import { scriptNode } from "./script.ts";
import { eventNode, scheduleNode, startNode, webhookNode } from "./triggers.ts";
import { agentNode, askNode } from "./work.ts";

export const CORE_NODE_TYPES: NodeType[] = [
  startNode,
  eventNode,
  scheduleNode,
  webhookNode,
  agentNode,
  scriptNode,
  commandNode,
  askNode,
  waitNode,
  switchNode,
  groupNode,
  loopNode,
  mapNode,
  raceNode,
  workflowNode,
  emitNode,
  computeNode,
  textNode,
];
