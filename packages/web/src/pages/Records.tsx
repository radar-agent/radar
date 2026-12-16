// Every record type Radar keeps, with the CLI's create, read, edit and delete (radar get|create|patch|delete).
import { DatabaseIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Confirm } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { Empty, Markdown, PageHeader, Skeleton } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, type Field, R, type Schema, useAction, useApi } from "@/lib/api";
import { href, navigate, recordHref } from "@/lib/router";
import { ago, when } from "@/lib/utils";

type Rec = Record<string, unknown> & { _html?: Record<string, string | null> };
const useSchema = () => useApi<Schema[]>("/api/schema");
const idOf = (row: Rec) => String(row.id ?? row.name ?? row.seq);

export function Records() {
  const s = useSchema();
  return (
    <>
      <PageHeader title="All records" sub="Everything Radar keeps, with the same create, read, edit and delete as the CLI." />
      {s.isLoading ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(s.data ?? []).map((r) => (
            <a
              key={r.name}
              href={href("r", r.name)}
              className="rounded-lg border bg-card p-4 text-foreground no-underline transition-colors hover:border-ring/60"
            >
              <div className="font-heading capitalize text-heading">{r.plural}</div>
              <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{r.doc}</p>
            </a>
          ))}
        </div>
      )}
    </>
  );
}

const cell = (f: Field | undefined, v: unknown) =>
  v === null || v === undefined || v === "" ? (
    <span className="text-muted-foreground">–</span>
  ) : f?.type === "timestamp" ? (
    <span className="whitespace-nowrap text-muted-foreground">{ago(v as number)} ago</span>
  ) : typeof v === "object" ? (
    <span className="font-mono text-xs">{JSON.stringify(v).slice(0, 80)}</span>
  ) : (
    String(v).slice(0, 140)
  );

export function RecordList({ res, params }: { res: string; params: URLSearchParams }) {
  const s = useSchema();
  const rows = useApi<Rec[]>(`${R(res)}?${new URLSearchParams([...params, ["table", "1"]])}`);
  const r = s.data?.find((x) => x.name === res || x.plural === res);
  if (!r || rows.isLoading) return <Skeleton className="h-[50vh]" />;
  return (
    <>
      <PageHeader title={<span className="capitalize">{r.plural}</span>} sub={r.doc}>
        {r.operations.create === true ? (
          <Button asChild>
            <a href={href("new", r.name)}>
              <PlusIcon /> New {r.name}
            </a>
          </Button>
        ) : null}
      </PageHeader>
      {rows.data?.length ? (
        <Card>
          <Table>
            <THead>
              <TR>
                {r.columns.map((c) => (
                  <TH key={c}>{c.replace(/_/g, " ")}</TH>
                ))}
              </TR>
            </THead>
            <TBody>
              {rows.data.slice(0, 500).map((row) => (
                <TR key={idOf(row)} className="cursor-pointer hover:bg-accent/50" onClick={() => navigate(recordHref(r.name, idOf(row)))}>
                  {r.columns.map((c) => (
                    <TD key={c} className={c === r.id ? "font-mono text-xs" : ""}>
                      {cell(r.fields[c], row[c])}
                    </TD>
                  ))}
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      ) : (
        <Empty icon={<DatabaseIcon />} title={`No ${r.plural}`} />
      )}
      {(rows.data?.length ?? 0) > 500 ? (
        <p className="mt-2 text-xs text-muted-foreground">Showing the first 500; filter with ?field=value in the address.</p>
      ) : null}
    </>
  );
}

export function RecordPage({ res, id }: { res: string; id: string }) {
  const s = useSchema();
  const rec = useApi<Rec>(R(res, id));
  const [del, setDel] = useState(false);
  const remove = useAction(() => api(R(res, id), { method: "DELETE" }), `Deleted ${res} ${id}`);
  const r = s.data?.find((x) => x.name === res);
  if (!r || !rec.data) return <Skeleton className="h-[50vh]" />;
  const d = rec.data;
  const blocked = Object.entries(r.operations).filter(([, v]) => v !== true);
  return (
    <>
      <PageHeader eyebrow={r.name} title={String(d.title ?? d.statement ?? d.name ?? id).slice(0, 140)}>
        {r.operations.patch === true ? (
          <Button asChild variant="outline" size="sm">
            <a href={`#/r/${res}/${encodeURIComponent(id)}/edit`}>
              <PencilIcon /> Edit
            </a>
          </Button>
        ) : null}
        {r.operations.delete === true ? (
          <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDel(true)}>
            <Trash2Icon /> Delete
          </Button>
        ) : null}
      </PageHeader>
      <Card>
        <Table>
          <TBody>
            {Object.entries(d)
              .filter(([k]) => k !== "_html")
              .map(([k, v]) => (
                <TR key={k}>
                  <TH className="w-44 align-top">{k.replace(/_/g, " ")}</TH>
                  <TD>
                    {d._html?.[k] ? (
                      <Markdown html={d._html[k]} />
                    ) : v === null || v === undefined || v === "" ? (
                      <span className="text-muted-foreground">–</span>
                    ) : r.fields[k]?.type === "timestamp" ? (
                      when(v as number)
                    ) : typeof v === "object" ? (
                      <pre className="overflow-x-auto font-mono text-xs">{JSON.stringify(v, null, 2)}</pre>
                    ) : (
                      <span className="whitespace-pre-wrap">{String(v)}</span>
                    )}
                  </TD>
                </TR>
              ))}
          </TBody>
        </Table>
      </Card>
      {blocked.length ? (
        <p className="mt-3 text-xs text-muted-foreground">{blocked.map(([op, why]) => `No ${op}: ${why}.`).join(" ")}</p>
      ) : null}
      <Confirm
        open={del}
        onOpenChange={setDel}
        title={`Delete ${res} ${id}?`}
        description="This can't be undone. Its history stays in the event log."
        confirm="Delete"
        destructive
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate(href("r", res)) })}
      />
    </>
  );
}

const asText = (f: Field, v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (f.type === "list" || f.type === "argv") return Array.isArray(v) ? v.join(f.type === "list" ? ", " : " ") : String(v);
  if (f.type === "json") return typeof v === "string" ? v : JSON.stringify(v, null, 2);
  if (f.type === "timestamp") {
    const d = new Date(v as number);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  return String(v);
};

export function RecordForm({ res, id }: { res: string; id?: string }) {
  const s = useSchema();
  const editing = id !== undefined;
  const rec = useApi<Rec>(editing ? R(res, id) : null);
  const r = s.data?.find((x) => x.name === res);
  const [values, setValues] = useState<Record<string, string>>({});
  const save = useAction(
    (body: Record<string, string>) => api<Rec>(editing ? R(res, id) : R(res), { method: editing ? "PATCH" : "POST", body }),
    editing ? "Saved" : "Created",
  );
  if (!r || (editing && !rec.data)) return <Skeleton className="h-[50vh]" />;
  const base: Rec = rec.data ?? {};
  const fields = Object.entries(r.fields).filter(([, f]) => f.access === "rw" || (!editing && f.access === "create"));
  const value = (k: string, f: Field) => values[k] ?? (f.type === "bool" ? String(base[k] === true) : asText(f, base[k]));
  const set = (k: string, v: string) => setValues((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, string> = {};
    for (const [k, f] of fields) {
      if (!(k in values)) continue;
      let v = values[k] as string;
      if (f.type === "timestamp" && v) v = String(new Date(v).getTime());
      if (!editing && v === "") continue;
      body[k] = v === "" ? "null" : v;
    }
    save.mutate(body, { onSuccess: (saved) => navigate(recordHref(res, String(saved?.id ?? saved?.name ?? id))) });
  };
  return (
    <>
      <PageHeader
        title={res === "config" ? "Settings" : editing ? `Edit ${res} ${id}` : `New ${res}`}
        sub={
          res === "config"
            ? "Every setting Radar has, each explained, saved to ~/.radar/config.json. Models, git hosts and services also have pages of their own."
            : r.doc
        }
      />
      <Card>
        <CardContent>
          <form onSubmit={submit} className="grid gap-x-6 gap-y-4 md:grid-cols-[180px_minmax(0,1fr)]">
            {fields.map(([k, f]) => (
              <div key={k} className="contents">
                <Label htmlFor={`f-${k}`} className="pt-2 capitalize">
                  {k
                    .replace(/_/g, " ")
                    .replace(/([a-z])([A-Z])/g, "$1 $2")
                    .toLowerCase()}
                  {f.required ? <span className="text-destructive"> *</span> : null}
                </Label>
                <div className="flex flex-col gap-1">
                  {f.type === "enum" ? (
                    <NativeSelect id={`f-${k}`} value={value(k, f)} onChange={(e) => set(k, e.target.value)}>
                      {f.nullable || !editing ? <option value="">–</option> : null}
                      {(f.values ?? []).map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : f.type === "bool" ? (
                    <input
                      id={`f-${k}`}
                      type="checkbox"
                      className="mt-2.5 size-4 accent-primary"
                      checked={value(k, f) === "true"}
                      onChange={(e) => set(k, String(e.target.checked))}
                    />
                  ) : f.type === "text" || f.type === "json" ? (
                    <Textarea
                      id={`f-${k}`}
                      rows={f.type === "json" ? 6 : 5}
                      value={value(k, f)}
                      onChange={(e) => set(k, e.target.value)}
                      className={f.type === "json" ? "font-mono text-xs" : ""}
                    />
                  ) : (
                    <Input
                      id={`f-${k}`}
                      type={f.type === "int" ? "number" : f.type === "timestamp" ? "datetime-local" : "text"}
                      value={value(k, f)}
                      onChange={(e) => set(k, e.target.value)}
                    />
                  )}
                  {f.doc ? <p className="text-xs text-muted-foreground">{f.doc}</p> : null}
                </div>
              </div>
            ))}
            <div className="flex gap-2 md:col-start-2">
              <Button type="submit" disabled={save.isPending}>
                {editing ? "Save" : "Create"}
              </Button>
              <Button type="button" variant="ghost" onClick={() => history.back()}>
                Cancel
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </>
  );
}
