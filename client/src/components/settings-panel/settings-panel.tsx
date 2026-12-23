"use client"

import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer"
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field"
import {
  NumberInput,
  NumberInputControl,
  NumberInputGroup,
} from "@ui-sdk/react/number-input"
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio"
import { Slider, SliderControl, SliderIndicator, SliderThumb, SliderTrack } from "@ui-sdk/react/slider"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import { useEffect, useState, type ReactNode } from "react"
import { clampBatch } from "../../lib/settings"
import {
  MAX_BATCH,
  MIN_BATCH,
  type AgentSettings,
  type ModelOption,
  type ModelsResponse,
  type Provider,
  type SettingsUpdate,
} from "../../types/settings"
import "./settings-panel.css"
import { MinusIcon, PlusIcon, XIcon } from "../icons"

export interface SettingsPanelProps {
  open: boolean
  onOpenChange(open: boolean): void
  settings: AgentSettings
  /** User changes, one field each. */
  onChange(update: SettingsUpdate): void
  models: ModelsResponse
  /** Fields the agent has just changed, highlighted briefly. Memoize it: a new set restarts the highlight. */
  changed: ReadonlySet<keyof AgentSettings>
  /** The server couldn't be asked which models it has. */
  offline?: boolean
}

const HIGHLIGHT_MS = 1500
const STEP = 5

const providerNames: Record<Provider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google",
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
const openShortcut = isMac ? "⌘K" : "Ctrl+K"

const sectionClass = "flex flex-col gap-2 rounded-md p-1"
const optionClass =
  "flex cursor-default items-start gap-2.5 rounded-md border border-line bg-surface px-2.5 py-2 has-[[data-checked]]:border-accent has-[[data-checked]]:bg-accent-soft has-[[data-disabled]]:text-muted"
const stepButton =
  "inline-flex h-7 w-7 items-center justify-center rounded-md border border-line bg-surface hover:bg-canvas disabled:cursor-default disabled:text-muted disabled:hover:bg-surface"

/** Rows for the batch size: typed integers are kept, step buttons move by STEP. */
function batchNeighbours(current: number) {
  return {
    less: clampBatch(Math.ceil(current / STEP) * STEP - STEP),
    more: clampBatch(Math.floor(current / STEP) * STEP + STEP),
  }
}

export function SettingsPanel({ open, onOpenChange, settings, onChange, models, changed, offline }: SettingsPanelProps) {
  // Lights each changed field for HIGHLIGHT_MS, then lets it go.
  const [flashing, setFlashing] = useState<ReadonlySet<keyof AgentSettings>>(new Set())
  useEffect(() => {
    setFlashing(new Set(changed))
    if (changed.size === 0) return
    const timer = window.setTimeout(() => setFlashing(new Set()), HIGHLIGHT_MS)
    return () => window.clearTimeout(timer)
  }, [changed])

  // Typed batch sizes stay local until committed, so "20" isn't clamped to "2" on the way.
  const [batchDraft, setBatchDraft] = useState<number | null>(settings.batchSize)
  useEffect(() => setBatchDraft(settings.batchSize), [settings.batchSize])

  function commitBatch(next: number | null) {
    const value = clampBatch(next ?? settings.batchSize)
    setBatchDraft(value)
    if (value !== settings.batchSize) onChange({ batchSize: value })
  }

  const providerLabel = (option: ModelOption) => providerNames[option.provider]
  const neighbours = batchNeighbours(settings.batchSize)
  const flash = (key: keyof AgentSettings) => (flashing.has(key) ? "" : undefined)

  const modelNote: ReactNode = offline
    ? "Couldn't reach the server to check which models are available."
    : models.mock
      ? "No API keys on the server. Answers come from the built-in mock."
      : null

  return (
    <Drawer open={open} onOpenChange={(next) => onOpenChange(next)} modal={false} side="right" closeOnOutsidePress={false}>
      <DrawerContent
        initialFocus='[data-slot="radio"][data-checked]'
        className="settings-panel absolute top-[var(--top-height,3rem)] right-0 bottom-0 z-40 flex w-[360px] max-w-[calc(100vw-1.5rem)] flex-col gap-4 overflow-y-auto border-l border-line bg-surface p-4 text-ink shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <DrawerTitle className="text-base font-semibold">Agent settings</DrawerTitle>
            <DrawerDescription className="text-muted">Used by the next run.</DrawerDescription>
          </div>
          <DrawerClose className={`${stepButton} w-auto gap-1.5 px-2.5`}>
            <XIcon size={14} />
            Close
          </DrawerClose>
        </div>

        <Field className={sectionClass} data-changed={flash("model")}>
          <FieldLabel className="font-medium">Model</FieldLabel>
          <RadioGroup
            value={settings.model}
            onValueChange={(value) => {
              if (value) onChange({ model: value })
            }}
            className="flex flex-col gap-1.5"
          >
            {models.models.map((option) => (
              <label key={option.id} className={optionClass}>
                <Radio value={option.id} disabled={!option.available} className="mt-0.5">
                  <RadioIndicator />
                </Radio>
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{option.label}</span>
                  <span className="text-muted">
                    {providerLabel(option)}
                    {!option.available && " · No API key on the server"}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
          {modelNote && <FieldDescription className="text-muted">{modelNote}</FieldDescription>}
        </Field>

        <div className={sectionClass} data-changed={flash("batchSize")}>
          <Field className="flex flex-col gap-1.5">
            <FieldLabel className="font-medium">Batch size</FieldLabel>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Fewer rows per batch"
                className={stepButton}
                disabled={settings.batchSize <= MIN_BATCH}
                onClick={() => commitBatch(neighbours.less)}
              >
                <MinusIcon size={14} />
              </button>
              <NumberInput
                value={batchDraft}
                onValueChange={(value) => setBatchDraft(value)}
                onValueCommit={(value) => commitBatch(value)}
                min={MIN_BATCH}
                max={MAX_BATCH}
                step={1}
                largeStep={STEP}
                className="w-20"
              >
                <NumberInputGroup className="h-7 rounded-md border border-line bg-surface">
                  <NumberInputControl className="h-full w-full bg-transparent px-2 text-center tabular-nums" />
                </NumberInputGroup>
              </NumberInput>
              <button
                type="button"
                aria-label="More rows per batch"
                className={stepButton}
                disabled={settings.batchSize >= MAX_BATCH}
                onClick={() => commitBatch(neighbours.more)}
              >
                <PlusIcon size={14} />
              </button>
            </div>
            <FieldDescription className="text-muted">Rows sent to the model at a time. Every selected row is still filled.</FieldDescription>
          </Field>
          <Slider
            value={settings.batchSize}
            onValueChange={(value) => {
              const next = Array.isArray(value) ? value[0] : value
              if (typeof next === "number") onChange({ batchSize: clampBatch(next) })
            }}
            min={MIN_BATCH}
            max={MAX_BATCH}
            step={1}
            largeStep={STEP}
            aria-label="Batch size slider"
          >
            <SliderControl>
              <SliderTrack>
                <SliderIndicator />
                <SliderThumb aria-label="Batch size" />
              </SliderTrack>
            </SliderControl>
          </Slider>
        </div>

        <Field className={`${sectionClass} flex-row items-start justify-between`} data-changed={flash("autoApprove")}>
          <div className="flex min-w-0 flex-col gap-0.5">
            <FieldLabel className="font-medium">Auto-approve low-risk changes</FieldLabel>
            <FieldDescription className="text-muted">
              Skips review when an empty text or yes/no cell is filled. Amounts, numbers, dates and overwritten values
              still wait for you.
            </FieldDescription>
          </div>
          <Switch checked={settings.autoApprove} onCheckedChange={(checked) => onChange({ autoApprove: checked })}>
            <SwitchThumb />
          </Switch>
        </Field>

        <Field className={`${sectionClass} flex-row items-start justify-between`} data-changed={flash("dryRun")}>
          <div className="flex min-w-0 flex-col gap-0.5">
            <FieldLabel className="font-medium">Dry run</FieldLabel>
            <FieldDescription className="text-muted">
              Shows what a run would change without touching the sheet. Apply or discard it from the agent bar. Canvas
              edits aren&apos;t affected.
            </FieldDescription>
          </div>
          <Switch checked={settings.dryRun} onCheckedChange={(checked) => onChange({ dryRun: checked })}>
            <SwitchThumb />
          </Switch>
        </Field>

        <p className="mt-auto border-t border-line pt-3 text-muted">
          Try “Switch to Gemini, set batch size to 20, and turn on auto-approve” in the agent bar or {openShortcut}.
        </p>
      </DrawerContent>
    </Drawer>
  )
}
