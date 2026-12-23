"use client"

import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu"
import { createParts, usePart, usePrimitive } from "@ui-sdk/react/primitive"
import { useRef, useState, type CSSProperties, type FormEvent } from "react"
import { connectError } from "../../lib/workflow"
import type {
  ActionOperation,
  AutomationCanvasProps,
  ConditionOp,
  FlowStep,
  NodeKind,
  Workflow,
  WorkflowNode,
} from "../../types/workflow"
import type { OpsColumn } from "../../types/workspace"
import {
  detailOf,
  edgeEnds,
  edgeKey,
  kindNames,
  nodeName,
  operations,
  readingOrder,
  rowsText,
  type NodeFields,
} from "./canvas-model"
import { canvas } from "./canvas-primitive"
import "./automation-canvas.css"
import { CheckIcon, CornersOutIcon, CpuIcon, FunnelIcon, LightningIcon, MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon, PaperPlaneTiltIcon, PauseIcon, PlayIcon, PlusIcon, StopIcon, TrashIcon, WarningCircleIcon, XIcon, type Icon } from "../icons"

const Parts = createParts(canvas, {
  surface: "div",
  world: "div",
  list: "div",
  node: "div",
  port: "span",
  edge: "path",
  edgeHit: "path",
  linkLine: "path",
  edgeRemove: "button",
  overlay: "div",
  content: "div",
  title: "h2",
  close: "button",
})

const kindIcons: Record<NodeKind, Icon> = {
  trigger: LightningIcon,
  filter: FunnelIcon,
  model: CpuIcon,
  action: PaperPlaneTiltIcon,
}

function KindIcon({ kind }: { kind: NodeKind }) {
  const Glyph = kindIcons[kind]
  return <Glyph size={14} />
}

function NodeCard({ node, workflow, columns, step }: { node: WorkflowNode; workflow: Workflow; columns: OpsColumn[]; step?: FlowStep }) {
  const detail = step?.detail && (step.status === "done" || step.status === "error") ? step.detail : detailOf(node, columns)
  const rows = rowsText(step)
  return (
    <Parts.Node
      value={node.id}
      className="ac-node"
      style={{ "--x": `${node.x}px`, "--y": `${node.y}px` } as CSSProperties}
      aria-label={nodeName(node, workflow, step)}
      aria-description={detail}
      data-kind={node.kind}
      data-status={step?.status}
    >
      <span className="ac-head">
        <span className="ac-icon">
          <KindIcon kind={node.kind} />
        </span>
        <span className="ac-kind">{kindNames[node.kind]}</span>
        {step?.status === "active" && <span className="ac-state">In progress</span>}
        {(step?.status === "done" || step?.status === "error") && (
          <span className="ac-state">
            {step.status === "done" ? <CheckIcon size={14} weight="bold" /> : <WarningCircleIcon size={14} />}
            {step.status === "error" ? "Failed" : (rows ?? "Done")}
          </span>
        )}
      </span>
      <span className="ac-label" title={node.label}>
        {node.label}
      </span>
      <span className="ac-detail" title={detail}>
        {detail}
      </span>
      {node.kind !== "trigger" && <span className="ac-port ac-in" aria-hidden="true" />}
      <Parts.Port value={node.id} className="ac-port ac-out" title="Drag to connect" />
    </Parts.Node>
  )
}

const opLabels: Record<ConditionOp, string> = {
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  eq: "is",
  neq: "is not",
  contains: "contains",
  empty: "is empty",
  not_empty: "is not empty",
}

type Save = (id: string, patch: Partial<NodeFields>, connect: string[], disconnect: string[], event?: Event) => void

interface EditFormProps {
  id: string
  workflow: Workflow
  columns: OpsColumn[]
  save: Save
  destroy(id: string, event?: Event): void
}

function EditForm({ id, workflow, columns, save, destroy }: EditFormProps) {
  // What it opened with, so saving only writes what was changed here.
  const [opened] = useState(() => {
    const node = workflow.nodes.find((item) => item.id === id)
    const to = workflow.edges.filter((edge) => edge.from === id).map((edge) => edge.to)
    return node && { node, to }
  })
  const node = opened?.node
  const [label, setLabel] = useState(node?.label ?? "")
  const [where, setWhere] = useState(!!node?.condition)
  const [columnKey, setColumnKey] = useState(node?.condition?.columnKey ?? columns[0]?.key ?? "")
  const [op, setOp] = useState<ConditionOp>(node?.condition?.op ?? "eq")
  const [value, setValue] = useState(node?.condition?.value ?? "")
  const [prompt, setPrompt] = useState(node?.prompt ?? "")
  const [outputs, setOutputs] = useState(node?.outputs?.join(", ") ?? "")
  const [operation, setOperation] = useState<ActionOperation>(node?.operation ?? "flag")
  const [to, setTo] = useState(opened?.to ?? [])
  const [error, setError] = useState("")
  if (!opened || !node) return null

  const conditional = node.kind === "trigger" || node.kind === "filter"
  const missing = where && !columns.some((column) => column.key === columnKey)
  const others = readingOrder(workflow.nodes.filter((item) => item.id !== id))
  const withoutOwn = { nodes: workflow.nodes, edges: workflow.edges.filter((edge) => edge.from !== id) }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!label.trim()) return setError("Give the step a name.")
    const patch: Partial<NodeFields> = {}
    if (label.trim() !== node.label) patch.label = label.trim()
    if (conditional) {
      const next = where && columnKey ? { columnKey, op, value: op === "empty" || op === "not_empty" ? "" : value.trim() } : undefined
      if (JSON.stringify(next) !== JSON.stringify(node.condition)) patch.condition = next
    } else if (node.kind === "model") {
      if (prompt.trim() !== (node.prompt ?? "")) patch.prompt = prompt.trim()
      const list = outputs.split(",").map((item) => item.trim()).filter(Boolean)
      if (list.join() !== (node.outputs ?? []).join()) patch.outputs = list.length ? list : undefined
    } else if (operation !== (node.operation ?? "flag")) patch.operation = operation
    save(
      id,
      patch,
      to.filter((item) => !opened.to.includes(item)),
      opened.to.filter((item) => !to.includes(item)),
      event.nativeEvent
    )
  }

  return (
    <form noValidate onSubmit={submit} className="ac-form">
      <label>
        <span>Label</span>
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "ac-form-error" : undefined}
        />
      </label>
      {error && (
        <p id="ac-form-error" role="alert" className="ac-error">
          {error}
        </p>
      )}
      {conditional && (
        <fieldset>
          <legend>Condition</legend>
          <div className="ac-radios">
            {[false, true].map((rows) => (
              <label key={String(rows)}>
                <input type="radio" name="ac-mode" checked={where === rows} onChange={() => setWhere(rows)} />
                {rows ? "Rows where" : "Every row"}
              </label>
            ))}
          </div>
          {where && (
            <>
              <select aria-label="Column" value={columnKey} onChange={(event) => setColumnKey(event.target.value)}>
                {!columns.some((column) => column.key === columnKey) && <option value={columnKey}>{columnKey || "No columns"} (missing)</option>}
                {columns.map((column) => (
                  <option key={column.key} value={column.key}>
                    {column.label}
                  </option>
                ))}
              </select>
              <select aria-label="Operator" value={op} onChange={(event) => setOp(event.target.value as ConditionOp)}>
                {Object.entries(opLabels).map(([key, text]) => (
                  <option key={key} value={key}>
                    {text}
                  </option>
                ))}
              </select>
              {op !== "empty" && op !== "not_empty" && (
                <input aria-label="Value" placeholder="Value" value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" />
              )}
              {missing && <p className="ac-note">This column isn't in the sheet any more. Pick another one.</p>}
            </>
          )}
        </fieldset>
      )}
      {node.kind === "model" && (
        <>
          <label>
            <span>Prompt</span>
            <textarea rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
          </label>
          <label>
            <span>Columns to fill (comma separated)</span>
            <input value={outputs} onChange={(event) => setOutputs(event.target.value)} autoComplete="off" />
          </label>
        </>
      )}
      {node.kind === "action" && (
        <label>
          <span>Operation</span>
          <select value={operation} onChange={(event) => setOperation(event.target.value as ActionOperation)}>
            {Object.entries(operations).map(([key, item]) => (
              <option key={key} value={key}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset>
        <legend>Leads to</legend>
        {others.length === 0 && <p className="ac-note">No other steps yet.</p>}
        <div className="ac-checks">
          {others.map((other) => {
            const checked = to.includes(other.id)
            const reason = checked ? undefined : connectError(withoutOwn, id, other.id)
            return (
              <div key={other.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!!reason}
                    aria-describedby={reason ? `ac-why-${other.id}` : undefined}
                    onChange={() => setTo(checked ? to.filter((item) => item !== other.id) : [...to, other.id])}
                  />
                  {other.label}
                </label>
                {reason && (
                  <p id={`ac-why-${other.id}`} className="ac-note">
                    {reason}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      </fieldset>
      <div className="ac-actions">
        <button type="button" className="ac-button ac-delete" onClick={(event) => destroy(id, event.nativeEvent)}>
          <TrashIcon size={14} />
          Delete step
        </button>
        <Parts.Close type="button" className="ac-button">
          Cancel
        </Parts.Close>
        <button type="submit" className="ac-button ac-primary">
          Save
        </button>
      </div>
    </form>
  )
}

function announcement({ status, done, total }: AutomationCanvasProps["run"]) {
  if (status === "running") return "Flow running."
  if (status === "paused") return `Flow paused after ${done} of ${total} steps.`
  if (status === "done") return `Flow finished. ${done} of ${total} steps run.`
  if (status === "error") return "Flow stopped with an error."
  return ""
}

const kinds: NodeKind[] = ["trigger", "filter", "model", "action"]

export function AutomationCanvas(props: AutomationCanvasProps) {
  const { workflow, columns, selection, run, runDisabledReason, className } = props
  const handle = usePrimitive(canvas, {
    workflow,
    selected: selection,
    onWorkflowChange: (next) => props.onChange(next),
    onSelectedChange: (ids) => props.onSelectionChange(ids),
  })
  // Each open is a fresh form, even for the step that was open before.
  const opens = useRef({ open: false, payload: null as unknown, count: 0 })
  const added = useRef<string | undefined>(undefined)
  const primary = useRef<HTMLButtonElement>(null)

  const active = run.status === "running" || run.status === "paused"
  const labelOf = (id: string) => workflow.nodes.find((node) => node.id === id)?.label ?? ""

  const addStep = (
    <Menu
      onAction={(kind) => {
        added.current = handle.api.add(kind as NodeKind)
      }}
    >
      <MenuTrigger className="ac-button">
        <PlusIcon size={14} />
        Add step
      </MenuTrigger>
      <MenuContent
        className="ac-menu"
        align="start"
        finalFocus={() => {
          const el = handle.api.nodeElement(added.current)
          added.current = undefined
          return el ?? handle.api.menuTrigger()
        }}
      >
        {kinds.map((kind) => (
          <MenuItem key={kind} value={kind} className="ac-menu-item" data-kind={kind}>
            <span className="ac-icon">
              <KindIcon kind={kind} />
            </span>
            {kindNames[kind]}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )

  return usePart(
    handle,
    "root",
    {},
    {
      className: `ac ${className ?? ""}`,
      ...{ "data-paused": run.status === "paused" ? "" : undefined },
      children: (
        <>
          <div role="status" className="sr-only">
            {announcement(run)}
          </div>
          <div className="ac-top">
            {workflow.nodes.length > 0 && (
              <div className="ac-toolbar">
                <button
                  ref={primary}
                  type="button"
                  className="ac-button ac-primary ac-run"
                  disabled={!active && !!runDisabledReason}
                  aria-describedby={!active && runDisabledReason ? "ac-why-not" : undefined}
                  onClick={() => (run.status === "running" ? props.onPause() : run.status === "paused" ? props.onResume() : props.onRun())}
                >
                  {run.status === "running" ? <PauseIcon size={14} weight="fill" /> : <PlayIcon size={14} weight="fill" />}
                  {run.status === "running" ? "Pause" : run.status === "paused" ? "Play" : "Run Flow"}
                </button>
                {active && (
                  <button
                    type="button"
                    className="ac-button"
                    onClick={() => {
                      props.onStop()
                      primary.current?.focus()
                    }}
                  >
                    <StopIcon size={14} weight="fill" />
                    Stop
                  </button>
                )}
                {run.status !== "idle" && (
                  <span className="ac-count">
                    {run.done} / {run.total} steps run
                  </span>
                )}
                <span className="ac-separator" />
                {addStep}
              </div>
            )}
            {!active && runDisabledReason && workflow.nodes.length > 0 && (
              <p id="ac-why-not" className="ac-banner">
                {runDisabledReason}
              </p>
            )}
            {run.status === "error" && run.error && (
              <p role="alert" className="ac-banner ac-banner-error">
                {run.error}
              </p>
            )}
            <Parts.Overlay className="ac-messages">
              {({ message }) => (
                <p role="status" className={message ? "ac-banner" : "sr-only"}>
                  {message}
                </p>
              )}
            </Parts.Overlay>
          </div>

          <Parts.Surface className="ac-surface">
            <Parts.World className="ac-world">
              <svg className="ac-edges" width="1" height="1">
                {workflow.edges.map(({ from, to }) => {
                  const key = edgeKey(from, to)
                  return (
                    <g key={key} data-from={from} data-to={to}>
                      <Parts.Edge value={key} className="ac-edge" data-active={run.steps[to]?.status === "active" ? "" : undefined} />
                      <Parts.EdgeHit value={key} className="ac-edge-hit" />
                    </g>
                  )
                })}
              </svg>
              <Parts.List aria-label="Workflow steps" className="ac-list">
                {workflow.nodes.map((node) => (
                  <NodeCard key={node.id} node={node} workflow={workflow} columns={columns} step={run.steps[node.id]} />
                ))}
              </Parts.List>
              <svg className="ac-edges" width="1" height="1">
                <Parts.LinkLine className="ac-link" />
              </svg>
              <Parts.Overlay className="ac-overlay">
                {({ edge }) => {
                  if (!edge) return null
                  const [from, to] = edgeEnds(edge)
                  return (
                    <Parts.EdgeRemove className="ac-edge-remove" aria-label={`Remove connection from ${labelOf(from)} to ${labelOf(to)}`} title="Remove connection">
                      <XIcon size={12} weight="bold" />
                    </Parts.EdgeRemove>
                  )
                }}
              </Parts.Overlay>
            </Parts.World>
          </Parts.Surface>

          {workflow.nodes.length === 0 ? (
            <div className="ac-empty">
              <p>No steps yet. Start with a trigger, then add what happens next.</p>
              {addStep}
            </div>
          ) : null}

          <div className="ac-zoom">
            <button type="button" className="ac-button ac-square" aria-label="Zoom out" onClick={() => handle.api.viewport.zoomBy(0.8)}>
              <MagnifyingGlassMinusIcon size={14} />
            </button>
            <button type="button" className="ac-button ac-square" aria-label="Zoom in" onClick={() => handle.api.viewport.zoomBy(1.25)}>
              <MagnifyingGlassPlusIcon size={14} />
            </button>
            <button type="button" className="ac-button" onClick={() => handle.api.fit()}>
              <CornersOutIcon size={14} />
              Fit
            </button>
          </div>

          <Parts.Content className="ac-popover" side="right" align="start" sideOffset={12} finalFocus={() => handle.api.nodeElement(handle.state.payload)}>
            {(state) => {
              const id = state.payload as string
              const seen = opens.current
              if ((state.open && !seen.open) || (state.open && seen.payload !== id)) seen.count++
              seen.open = state.open
              seen.payload = id
              const node = workflow.nodes.find((item) => item.id === id)
              return (
                <>
                  <Parts.Title className="ac-title">{node ? `Edit ${kindNames[node.kind].toLowerCase()}` : "Edit step"}</Parts.Title>
                  <EditForm key={`${seen.count}:${id}`} id={id} workflow={workflow} columns={columns} save={handle.api.save} destroy={handle.api.destroy} />
                </>
              )
            }}
          </Parts.Content>
        </>
      ),
    },
    "div"
  )
}
