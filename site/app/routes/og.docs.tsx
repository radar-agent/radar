import { ImageResponse } from "takumi-js/response";
import { source } from "@/lib/source";
import type { Route } from "./+types/og.docs";

// Each page's social card, rendered once at build: the page's title on Radar's plotting table, with the scope from the
// logo in the corner. 1200 x 630, the size every network crops to.
export function loader({ params }: Route.LoaderArgs) {
  const slugs = params["*"]
    .split("/")
    .filter((v) => v.length > 0)
    .slice(0, -1);
  const page = source.getPage(slugs);
  if (!page) throw new Response(undefined, { status: 404 });
  return new ImageResponse(<Card title={page.data.title} description={page.data.description} section={slugs[0]} />, {
    width: 1200,
    height: 630,
    format: "png",
  });
}

const green = "#21cc76";
const glow = "#4be592";

function Ring({ size, opacity }: { size: number; opacity: number }) {
  return (
    <div
      style={{
        position: "absolute",
        right: 170 - size / 2,
        top: 315 - size / 2,
        width: size,
        height: size,
        borderRadius: "50%",
        border: `3px solid rgba(33,204,118,${opacity})`,
      }}
    />
  );
}

function Card({ title, description, section }: { title: string; description?: string; section?: string }) {
  return (
    <div
      style={{
        display: "flex",
        position: "relative",
        width: "100%",
        height: "100%",
        backgroundColor: "#070808",
        backgroundImage: "radial-gradient(circle at 85% 50%, #141616 0%, #070808 60%)",
        color: "#bac4be",
        padding: "64px 72px",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <Ring size={720} opacity={0.18} />
      <Ring size={500} opacity={0.22} />
      <Ring size={280} opacity={0.3} />
      <div style={{ position: "absolute", right: 155, top: 300, width: 30, height: 30, borderRadius: "50%", backgroundColor: glow }} />
      <div
        style={{
          position: "absolute",
          right: 60,
          top: 150,
          width: 34,
          height: 34,
          borderRadius: "50%",
          backgroundColor: "#d4ffe8",
          boxShadow: `0 0 40px ${glow}`,
        }}
      />
      <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
        <div style={{ width: 22, height: 22, borderRadius: "50%", border: `4px solid ${green}` }} />
        <div style={{ fontSize: 30, fontWeight: 700, color: "#f3f6f4", letterSpacing: "-0.01em" }}>Radar</div>
        <div style={{ fontSize: 20, letterSpacing: "0.2em", color: green, marginLeft: 12 }}>{(section ?? "docs").toUpperCase()}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginTop: "auto", maxWidth: 820 }}>
        <div style={{ fontSize: 76, fontWeight: 800, color: "#f3f6f4", lineHeight: 1.05, letterSpacing: "-0.02em" }}>{title}</div>
        {description ? <div style={{ fontSize: 32, marginTop: 24, lineHeight: 1.35, color: "#aab5af" }}>{description}</div> : null}
        <div style={{ fontSize: 20, letterSpacing: "0.2em", color: "#4c7a62", marginTop: 40 }}>RADAR-AGENT.DEV</div>
      </div>
    </div>
  );
}
