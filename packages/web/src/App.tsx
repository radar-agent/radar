import { Component, type ReactNode, Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { CommandPalette } from "./components/CommandPalette";
import { InsightsPage } from "./components/InsightsLazy";
import { RadarLauncher } from "./components/RadarLauncher";
import { Sidebar } from "./components/Sidebar";
import { Skeleton } from "./components/ui/misc";
import { queryClient, uploadFiles } from "./lib/api";
import { useLive } from "./lib/live";
import { type Route, useRoute } from "./lib/router";
import { Activity } from "./pages/Activity";
import { BoardPage } from "./pages/Board";
import { FlowPage } from "./pages/Flow";
import { GitHosts } from "./pages/GitHosts";
import { GraphPage } from "./pages/Graph";
import { Home } from "./pages/Home";
import { Inbox } from "./pages/Inbox";
import { Machines } from "./pages/Machines";
import { Meetings } from "./pages/Meetings";
import { Memory, NotePage } from "./pages/Memory";
import { Models } from "./pages/Models";
import { PluginFrame, PluginPageView, Plugins } from "./pages/Plugins";
import { Prs } from "./pages/Prs";
import { RecordForm, RecordList, RecordPage, Records } from "./pages/Records";
import { Repos } from "./pages/Repos";
import { RolePage, Roles } from "./pages/Roles";
import { Rules } from "./pages/Rules";
import { Services } from "./pages/Services";
import { Settings } from "./pages/Settings";
import { StreamPage, Streams } from "./pages/Stream";
import { TicketPage } from "./pages/Ticket";
import { Voices } from "./pages/Voices";

function page(r: Route): { node: ReactNode; nav: string; wide?: boolean } {
  const [top = "", a, ...rest] = r.parts;
  switch (top) {
    case "":
      return { node: <Home />, nav: "home", wide: true };
    case "inbox":
      return { node: <Inbox />, nav: "inbox", wide: true };
    case "board":
      return { node: <BoardPage stream={r.params.get("stream") ?? ""} />, nav: "board", wide: true };
    case "graph":
      return { node: <GraphPage scope={r.params.get("scope") ?? ""} />, nav: "graph", wide: true };
    case "flow":
      return { node: <FlowPage stream={r.params.get("stream") ?? ""} />, nav: "flow", wide: true };
    case "streams":
      return a ? { node: <StreamPage name={a} />, nav: `stream:${a}`, wide: true } : { node: <Streams />, nav: "streams", wide: true };
    case "ticket":
      return { node: <TicketPage id={a ?? ""} />, nav: "board" };
    case "plugins":
      return rest[0] === "pages" && rest[1] && a
        ? { node: <PluginFrame name={decodeURIComponent(a)} page={decodeURIComponent(rest[1])} />, nav: "plugins", wide: true }
        : a
          ? { node: <PluginPageView name={decodeURIComponent(a)} />, nav: "plugins", wide: true }
          : { node: <Plugins />, nav: "plugins", wide: true };
    case "services":
      return { node: <Services />, nav: "services" };
    case "meetings":
      return { node: <Meetings />, nav: "meetings", wide: true };
    case "memory":
      return { node: <Memory q={r.params.get("q") ?? ""} />, nav: "memory" };
    case "note":
      return { node: <NotePage id={[a, ...rest].join("/")} />, nav: "memory" };
    case "rules":
      return { node: <Rules status={r.params.get("status") ?? "proposed"} />, nav: "rules" };
    case "voices":
      return { node: <Voices />, nav: "voices" };
    case "prs":
      return { node: <Prs />, nav: "prs", wide: true };
    case "roles":
      return a ? { node: <RolePage name={decodeURIComponent(a)} />, nav: "roles" } : { node: <Roles />, nav: "roles" };
    case "models":
      return { node: <Models />, nav: "models", wide: true };
    case "machines":
      return { node: <Machines />, nav: "machines" };
    case "git-hosts":
      return { node: <GitHosts />, nav: "git-hosts" };
    case "repos":
      return { node: <Repos />, nav: "repos" };
    case "settings":
      return { node: <Settings />, nav: "settings", wide: true };
    case "activity":
      return { node: <Activity />, nav: "activity", wide: true };
    case "insights":
      return {
        node: (
          <Suspense fallback={<Skeleton className="h-[70vh] rounded-xl" />}>
            <InsightsPage />
          </Suspense>
        ),
        nav: "insights",
        wide: true,
      };
    case "records":
      return { node: <Records />, nav: "records" };
    case "new":
      return { node: <RecordForm res={a ?? ""} />, nav: "records" };
    case "r": {
      if (!a) return { node: <Records />, nav: "records" };
      const nav = a === "config" ? "settings" : "records";
      if (!rest.length) return { node: <RecordList res={a} params={r.params} />, nav, wide: true };
      if (rest.at(-1) === "edit") return { node: <RecordForm res={a} id={rest.slice(0, -1).join("/")} />, nav };
      return { node: <RecordPage res={a} id={rest.join("/")} />, nav };
    }
    default:
      return { node: <div className="text-muted-foreground">Nothing at {r.path}.</div>, nav: "" };
  }
}

class Boundary extends Component<{ children: ReactNode; at: string }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidUpdate(prev: { at: string }) {
    if (prev.at !== this.props.at && this.state.error) this.setState({ error: null });
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-6">
        <h2 className="text-lg">Something went wrong</h2>
        <p className="mt-1 text-sm text-muted-foreground">{this.state.error.message}</p>
      </div>
    );
  }
}

export function App() {
  const route = useRoute();
  const live = useLive();
  const [palette, setPalette] = useState(false);
  const { node, nav, wide } = page(route);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: route.path is the trigger: back to the top on every new page
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.path]);
  // Radar's UI was restarted with another token (or the cookie went): say so, instead of every page looking empty.
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    const on = () => setLocked(true);
    window.addEventListener("radar:locked-out", on);
    return () => window.removeEventListener("radar:locked-out", on);
  }, []);
  // A meeting file dropped anywhere goes to Radar (the Meetings page has its own drop zone and stops these).
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const over = (e: DragEvent) => {
      if (hasFiles(e)) {
        e.preventDefault();
        setDragging(true);
      }
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length)
        uploadFiles(files).then(
          (m) => {
            toast.success(m.join(" "));
            queryClient.invalidateQueries();
          },
          (err: Error) => toast.error(err.message),
        );
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <Sidebar active={nav} live={live} onPalette={() => setPalette(true)} />
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8">
        <div className={wide ? "mx-auto max-w-[1600px]" : "mx-auto max-w-5xl"}>
          {locked ? (
            <div role="alert" className="mb-6 rounded-lg border border-warning/60 bg-warning/5 px-4 py-3 text-sm">
              <div className="font-heading text-heading">This page lost its access to Radar</div>
              <div className="mt-1 text-muted-foreground">
                Radar's UI was restarted, so what's shown here may be empty or stale. Open the link{" "}
                <code className="font-mono">radar ui</code> printed in its tab (it signs this browser in again).
              </div>
            </div>
          ) : null}
          <Boundary at={route.path}>{node}</Boundary>
        </div>
      </main>
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <RadarLauncher hidden={nav === "home"} />
      {dragging ? (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/80 backdrop-blur-sm">
          <div className="text-center">
            <div className="font-heading text-xl text-heading">Drop to send it to Radar</div>
            <div className="mt-1 text-sm text-muted-foreground">
              Meeting notes or transcripts: Radar keeps what was promised, decided and learned.
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
