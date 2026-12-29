// Every command `radar` has, statically: the dispatcher (src/cli/dispatch.ts) resolves a command line against this list,
// and `radar help` (src/cli/help.ts) is built from it. A new command is a file under commands/ and a line here.
import { setRadarText } from "../../policy/text.ts";
import { type Command, MODULE_COMMANDS, textWords } from "../command.ts";
import answer from "./answer.ts";
import askEscalate from "./ask/escalate.ts";
import askList from "./ask/list.ts";
import askShow from "./ask/show.ts";
import ask from "./ask.ts";
import autonomy from "./autonomy.ts";
import block from "./block.ts";
import claim from "./claim.ts";
import classify from "./classify.ts";
import conductor from "./conductor.ts";
import context from "./context.ts";
import create from "./create.ts";
import deleteCmd from "./delete.ts";
import demo from "./demo.ts";
import deps from "./deps.ts";
import digest from "./digest.ts";
import doctor from "./doctor.ts";
import done from "./done.ts";
import draftDiscard from "./draft/discard.ts";
import draftFinish from "./draft/finish.ts";
import draft from "./draft.ts";
import evalSycophancy from "./eval/sycophancy.ts";
import evalCmd from "./eval.ts";
import events from "./events.ts";
import { findCommand } from "./find.ts";
import finding from "./finding.ts";
import flagAccept from "./flag/accept.ts";
import flagReject from "./flag/reject.ts";
import flag from "./flag.ts";
import forgeAdd from "./forge/add.ts";
import forgeHook from "./forge/hook.ts";
import forgeList from "./forge/list.ts";
import forgeRemove from "./forge/remove.ts";
import forgeTest from "./forge/test.ts";
import forge from "./forge.ts";
import get from "./get.ts";
import handoff from "./handoff.ts";
import { helpCommand } from "./help.ts";
import hook from "./hook.ts";
import hub from "./hub.ts";
import identityGaps from "./identity/gaps.ts";
import identityHistory from "./identity/history.ts";
import identityRestore from "./identity/restore.ts";
import identitySet from "./identity/set.ts";
import identityShow from "./identity/show.ts";
import identity from "./identity.ts";
import inbox from "./inbox.ts";
import init from "./init.ts";
import land from "./land.ts";
import lead from "./lead.ts";
import list from "./list.ts";
import logs from "./logs.ts";
import machineAdd from "./machine/add.ts";
import machineList from "./machine/list.ts";
import machineRecheck from "./machine/recheck.ts";
import machineRemove from "./machine/remove.ts";
import machineSet from "./machine/set.ts";
import machine from "./machine.ts";
import meet from "./meet.ts";
import metrics from "./metrics.ts";
import modelsAdd from "./models/add.ts";
import modelsBrief from "./models/brief.ts";
import modelsBudget from "./models/budget.ts";
import modelsChecked from "./models/checked.ts";
import modelsDisable from "./models/disable.ts";
import modelsEnable from "./models/enable.ts";
import modelsKey from "./models/key.ts";
import modelsList from "./models/list.ts";
import modelsNote from "./models/note.ts";
import modelsPick from "./models/pick.ts";
import modelsPrivacy from "./models/privacy.ts";
import modelsReset from "./models/reset.ts";
import modelsRoute from "./models/route.ts";
import modelsServerAdd from "./models/server/add.ts";
import modelsServerProbe from "./models/server/probe.ts";
import modelsServerRemove from "./models/server/remove.ts";
import modelsServer from "./models/server.ts";
import modelsStatus from "./models/status.ts";
import modelsTest from "./models/test.ts";
import modelsUnchecked from "./models/unchecked.ts";
import models from "./models.ts";
import newCmd from "./new.ts";
import nodeFinishRun from "./node/finish-run.ts";
import nodeJoin from "./node/join.ts";
import nodeRun from "./node/run.ts";
import nodeStatus from "./node/status.ts";
import nodeWorkRun from "./node/work-run.ts";
import node from "./node.ts";
import note from "./note.ts";
import now from "./now.ts";
import patch from "./patch.ts";
import peek from "./peek.ts";
import poolDocker from "./pool/docker.ts";
import poolRepair from "./pool/repair.ts";
import poolShrink from "./pool/shrink.ts";
import pool from "./pool.ts";
import prAdopt from "./pr/adopt.ts";
import prClose from "./pr/close.ts";
import prComment from "./pr/comment.ts";
import prCreate from "./pr/create.ts";
import prDiff from "./pr/diff.ts";
import prDrop from "./pr/drop.ts";
import prEdit from "./pr/edit.ts";
import prFollow from "./pr/follow.ts";
import prLabel from "./pr/label.ts";
import prList from "./pr/list.ts";
import prOrder from "./pr/order.ts";
import prPushFastForward from "./pr/push-fast-forward.ts";
import prPushRebased from "./pr/push-rebased.ts";
import prReady from "./pr/ready.ts";
import prReply from "./pr/reply.ts";
import prRequestReview from "./pr/request-review.ts";
import prRerequest from "./pr/rerequest.ts";
import prRerun from "./pr/rerun.ts";
import prResolve from "./pr/resolve.ts";
import prReview from "./pr/review.ts";
import prRound from "./pr/round.ts";
import prShepherd from "./pr/shepherd.ts";
import prShow from "./pr/show.ts";
import prSkip from "./pr/skip.ts";
import prSync from "./pr/sync.ts";
import prTakeover from "./pr/takeover.ts";
import pr from "./pr.ts";
import proposalAccept from "./proposal/accept.ts";
import proposalReject from "./proposal/reject.ts";
import proposal from "./proposal.ts";
import ready from "./ready.ts";
import registryAdd from "./registry/add.ts";
import registryList from "./registry/list.ts";
import registryRemove from "./registry/remove.ts";
import registry from "./registry.ts";
import relate from "./relate.ts";
import render from "./render.ts";
import repoAdd from "./repo/add.ts";
import repoEnv from "./repo/env.ts";
import repoLane from "./repo/lane.ts";
import repoList from "./repo/list.ts";
import repoRemove from "./repo/remove.ts";
import repoServices from "./repo/services.ts";
import repoSet from "./repo/set.ts";
import repoShow from "./repo/show.ts";
import repoStep from "./repo/step.ts";
import repo from "./repo.ts";
import resume from "./resume.ts";
import review from "./review.ts";
import roleHistory from "./role/history.ts";
import roleList from "./role/list.ts";
import roleNew from "./role/new.ts";
import roleRemove from "./role/remove.ts";
import roleRestore from "./role/restore.ts";
import roleSet from "./role/set.ts";
import roleShow from "./role/show.ts";
import role from "./role.ts";
import root from "./root.ts";
import ruleDepart from "./rule/depart.ts";
import rule from "./rule.ts";
import schema from "./schema.ts";
import search from "./search.ts";
import secretImport from "./secret/import.ts";
import secretList from "./secret/list.ts";
import secretMove from "./secret/move.ts";
import secretRm from "./secret/rm.ts";
import secretSet from "./secret/set.ts";
import secret from "./secret.ts";
import settings from "./settings.ts";
import show from "./show.ts";
import skillList from "./skill/list.ts";
import skillNew from "./skill/new.ts";
import skillSet from "./skill/set.ts";
import skillStats from "./skill/stats.ts";
import skill from "./skill.ts";
import sleep from "./sleep.ts";
import status from "./status.ts";
import stop from "./stop.ts";
import story from "./story.ts";
import streamHold from "./stream/hold.ts";
import streamList from "./stream/list.ts";
import streamNew from "./stream/new.ts";
import streamResume from "./stream/resume.ts";
import streamRm from "./stream/rm.ts";
import streamSet from "./stream/set.ts";
import stream from "./stream.ts";
import styleCss from "./style/css.ts";
import styleShow from "./style/show.ts";
import style from "./style.ts";
import telemetrySink from "./telemetry-sink.ts";
import tell from "./tell.ts";
import trace from "./trace.ts";
import trashEmpty from "./trash/empty.ts";
import trash from "./trash.ts";
import trunkAdopt from "./trunk/adopt.ts";
import trunkAssign from "./trunk/assign.ts";
import trunkCreate from "./trunk/create.ts";
import trunkLand from "./trunk/land.ts";
import trunkLandBranch from "./trunk/land-branch.ts";
import trunkOpenPr from "./trunk/open-pr.ts";
import trunkPullFastForward from "./trunk/pull-fast-forward.ts";
import trunkPushFastForward from "./trunk/push-fast-forward.ts";
import trunkPushRebased from "./trunk/push-rebased.ts";
import trunkRebaseOntoBase from "./trunk/rebase-onto-base.ts";
import trunkStatus from "./trunk/status.ts";
import trunk from "./trunk.ts";
import ui from "./ui.ts";
import unblock from "./unblock.ts";
import usage from "./usage.ts";
import version from "./version.ts";
import voiceDescribe from "./voice/describe.ts";
import voiceLearn from "./voice/learn.ts";
import voiceShow from "./voice/show.ts";
import voiceTune from "./voice/tune.ts";
import voice from "./voice.ts";
import work from "./work.ts";
import write from "./write.ts";

/** `radar` with no words. */
export const ROOT: Command = root;

export const COMMANDS: Command[] = [
  answer,
  ask,
  askEscalate,
  askShow,
  askList,
  block,
  claim,
  classify,
  conductor,
  context,
  create,
  deleteCmd,
  demo,
  deps,
  digest,
  doctor,
  done,
  draft,
  draftDiscard,
  draftFinish,
  evalCmd,
  evalSycophancy,
  events,
  finding,
  flag,
  flagAccept,
  flagReject,
  forge,
  forgeAdd,
  forgeHook,
  forgeList,
  forgeRemove,
  forgeTest,
  get,
  handoff,
  hook,
  hub,
  identity,
  identityGaps,
  identityHistory,
  identityRestore,
  identitySet,
  identityShow,
  inbox,
  init,
  land,
  lead,
  list,
  logs,
  machine,
  machineAdd,
  machineList,
  machineRecheck,
  machineRemove,
  machineSet,
  meet,
  metrics,
  models,
  modelsAdd,
  modelsBrief,
  modelsBudget,
  modelsChecked,
  modelsDisable,
  modelsEnable,
  modelsKey,
  modelsList,
  modelsNote,
  modelsPick,
  modelsPrivacy,
  modelsReset,
  modelsRoute,
  modelsServer,
  modelsServerAdd,
  modelsServerProbe,
  modelsServerRemove,
  modelsStatus,
  modelsTest,
  modelsUnchecked,
  newCmd,
  node,
  nodeFinishRun,
  nodeJoin,
  nodeRun,
  nodeStatus,
  nodeWorkRun,
  note,
  story,
  autonomy,
  now,
  patch,
  peek,
  pool,
  poolDocker,
  poolRepair,
  poolShrink,
  pr,
  prAdopt,
  prClose,
  prComment,
  prCreate,
  prDiff,
  prDrop,
  prEdit,
  prLabel,
  prList,
  prPushFastForward,
  prPushRebased,
  prOrder,
  prReady,
  prReply,
  prRequestReview,
  prRerequest,
  prRerun,
  prResolve,
  prReview,
  prRound,
  prShepherd,
  prShow,
  prSkip,
  prSync,
  prFollow,
  prTakeover,
  proposal,
  proposalAccept,
  proposalReject,
  ready,
  registry,
  registryAdd,
  registryList,
  registryRemove,
  relate,
  render,
  repo,
  repoAdd,
  repoLane,
  repoList,
  repoRemove,
  repoServices,
  repoSet,
  repoShow,
  repoStep,
  repoEnv,
  resume,
  review,
  role,
  skill,
  skillList,
  skillNew,
  skillSet,
  skillStats,
  roleHistory,
  roleList,
  roleNew,
  roleRemove,
  roleRestore,
  roleSet,
  roleShow,
  root,
  rule,
  ruleDepart,
  schema,
  search,
  secret,
  secretImport,
  secretList,
  secretMove,
  secretRm,
  secretSet,
  settings,
  show,
  sleep,
  status,
  stop,
  stream,
  streamHold,
  streamList,
  streamNew,
  streamResume,
  streamRm,
  streamSet,
  style,
  styleCss,
  styleShow,
  telemetrySink,
  tell,
  trace,
  trash,
  trashEmpty,
  trunk,
  trunkAdopt,
  trunkAssign,
  trunkCreate,
  trunkLandBranch,
  trunkLand,
  trunkOpenPr,
  trunkPullFastForward,
  trunkPushFastForward,
  trunkPushRebased,
  trunkRebaseOntoBase,
  trunkStatus,
  ui,
  unblock,
  usage,
  version,
  voice,
  voiceDescribe,
  voiceLearn,
  voiceShow,
  voiceTune,
  work,
  write,
];
COMMANDS.push(
  helpCommand(() => commands()),
  findCommand(() => commands()),
);

/** Every command: core's and the loaded modules'. */
export const commands = (): Command[] => [...COMMANDS, ...MODULE_COMMANDS.list()];

// The policy reads each command's free text as data, by the command's own declaration.
setRadarText((argv) => textWords(commands(), argv));
