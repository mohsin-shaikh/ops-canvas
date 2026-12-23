"use client"

import {
  createChange,
  createListbox,
  createPopup,
  createSelection,
  definePrimitive,
  popupContent,
  popupState,
  popupTitle,
  popupTrigger,
  type ChangeDetails,
  type PopupState,
} from "@ui-sdk/core"
import { popoverPreset } from "@ui-sdk/core/popover"
import { createParts } from "@ui-sdk/react/primitive"
import type { Template } from "../../lib/templates"

type PickerOptions = {
  defaultOpen?: boolean
  /** The loaded template's id, if the sheet still comes from one. */
  value: string[]
  onValueChange?: (value: string[], details: ChangeDetails<"item-press">) => void
  /** Also runs for the template that is already loaded, to load it again. */
  onChoose?: (id: string) => void
}

type PickerState = PopupState & { value: string[]; highlighted: string | null }

const picker = definePrimitive({
  name: "template-picker",
  options: { defaultOpen: "boolean", value: "value", onValueChange: "callback", onChoose: "callback" },
  controlled: ["value"],
  state: (options: PickerOptions): PickerState => ({
    ...popupState({}),
    value: options.value,
    highlighted: null,
  }),
  sync: (options) => ({ value: options.value }),
  api: (context) => {
    const change = createChange(context)
    const popup = createPopup(context, { preset: popoverPreset })
    const listbox = createListbox(context, { key: "highlighted" })
    const selection = createSelection(context, {
      key: "value",
      set: (value, details) => change("value", value, details),
      // The listbox owns arrow movement; one choice at a time needs no order.
      order: () => context.store.get().value,
    })
    return {
      ...popup,
      listbox,
      choose(id: string, event: Event) {
        selection.choose(id, { reason: "item-press", event })
        popup.close()
        context.options().onChoose?.(id)
      },
    }
  },
  slots: (slot) => ({
    root: slot({}),
    trigger: popupTrigger(slot),
    content: popupContent(slot),
    title: popupTitle(slot),
    list: slot({
      role: "listbox",
      keys: ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "typeahead", "Enter", " "],
      attrs: () => ({ tabindex: "-1" }),
      on: {
        keydown: (event, { api }) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return
          if (api.listbox.keydown(event)) return
          if (event.key !== "Enter" && event.key !== " ") return
          const id = (event.target as Element).closest<HTMLElement>("[data-template]")?.dataset.template
          if (!id) return
          event.preventDefault()
          api.choose(id, event)
        },
      },
    }),
    option: slot<{ value: string; label: string }>({
      role: "option",
      focus: "roving",
      props: { value: "string", label: "string" },
      attrs: (state, part) => ({
        ...part.api.listbox.attrs(state, part),
        "aria-selected": String(state.value.includes(part.key)),
        "data-template": part.key,
      }),
      press: ({ api, key }, event) => api.choose(key, event!),
      on: {
        pointermove: (event, { api, key }) => api.listbox.highlight(key, { event }),
      },
      bind: (el, part) => part.api.listbox.bind(el, part),
    }),
  }),
})

const Picker = createParts(picker, {
  root: "div",
  trigger: "button",
  content: "div",
  title: "h2",
  list: "div",
  option: "div",
})

export interface TemplatePickerProps {
  templates: Template[]
  current: string | null
  onChoose(template: Template): void
  className?: string
}

export function TemplatePicker({ templates, current, onChoose, className }: TemplatePickerProps) {
  const selected = templates.find((template) => template.id === current) ?? templates[0]
  return (
    <Picker.Root
      value={current ? [current] : []}
      onChoose={(id) => {
        const template = templates.find((item) => item.id === id)
        if (template) onChoose(template)
      }}
      className="contents"
    >
      <Picker.Trigger className={className}>
        Load Template
        <span aria-hidden="true" className="text-muted">
          ▾
        </span>
      </Picker.Trigger>
      <Picker.Content
        side="bottom"
        align="end"
        initialFocus={selected ? `[data-template="${selected.id}"]` : "auto"}
        className="m-0 w-80 max-w-[calc(100vw-24px)] rounded-lg border border-line bg-surface p-1 text-ink shadow-xl"
      >
        <Picker.Title className="sr-only">Demo templates</Picker.Title>
        <Picker.List aria-label="Demo templates">
          {templates.map((template) => (
            <Picker.Option
              key={template.id}
              value={template.id}
              label={template.name}
              className="cursor-default rounded-md px-2 py-1.5 data-highlighted:bg-accent-soft"
            >
              <span className="flex items-baseline gap-2">
                <span className="flex-1 font-medium">{template.name}</span>
                <span className="whitespace-nowrap text-muted tabular-nums">
                  {template.sheet.rows.length} {template.sheet.rows.length === 1 ? "row" : "rows"}
                </span>
              </span>
              <span className="block text-muted">{template.description}</span>
            </Picker.Option>
          ))}
        </Picker.List>
      </Picker.Content>
    </Picker.Root>
  )
}
