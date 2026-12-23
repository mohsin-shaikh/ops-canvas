"use client"

import { useId } from "react"
import {
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu"
import type { Template } from "../../lib/templates"

export interface SheetMenuProps {
  /** The sheet's name. Truncated on the trigger; the full name is in its title. */
  name: string
  templates: Template[]
  /** The loaded template's id, if the sheet still comes from one. */
  current: string | null
  /** Also runs for the template that is already loaded, to load it again. */
  onChooseTemplate(template: Template): void
  /** App opens the file dialog here. Runs synchronously inside the click or keydown event. */
  onUpload(): void
  onExport(): void
  sourceUrl: string
  /** Class for the trigger button. */
  className?: string
}

export function SheetMenu({
  name,
  templates,
  current,
  onChooseTemplate,
  onUpload,
  onExport,
  sourceUrl,
  className,
}: SheetMenuProps) {
  const templatesLabelId = useId()

  return (
    <Menu>
      <MenuTrigger
        aria-label={`Sheet: ${name}`}
        title={name}
        className={className}
      >
        <span className="max-w-48 truncate">{name}</span>
        <span aria-hidden="true" className="text-muted">
          ▾
        </span>
      </MenuTrigger>
      <MenuContent
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        className="flex max-h-(--available-height) w-80 max-w-[calc(100vw-24px)] flex-col rounded-lg border border-line bg-surface p-1 text-ink shadow-xl outline-none"
      >
        <div className="min-h-0 overflow-y-auto">
          <MenuItem
            value="upload"
            onSelect={() => onUpload()}
            className="cursor-default rounded-md px-2 py-1.5 data-highlighted:bg-accent-soft"
          >
            Upload CSV…
          </MenuItem>
          <MenuItem
            value="export"
            onSelect={() => onExport()}
            className="cursor-default rounded-md px-2 py-1.5 data-highlighted:bg-accent-soft"
          >
            Export CSV
          </MenuItem>
          <MenuSeparator className="my-1 h-px bg-line" />
          {templates.length > 0 && (
            <MenuRadioGroup value={current} aria-labelledby={templatesLabelId}>
              <MenuGroupLabel
                id={templatesLabelId}
                className="block px-2 pt-1.5 pb-1 text-muted"
              >
                Templates
              </MenuGroupLabel>
                {templates.map((template) => {
                  const rows = template.sheet.rows.length
                  return (
                    <MenuRadioItem
                      key={template.id}
                      value={template.id}
                      label={template.name}
                      closeOnSelect
                      // Enter and Space click the item too, so this covers keyboard use.
                      // Reloads the template even when it is already the current one.
                      onClick={() => onChooseTemplate(template)}
                      className="cursor-default rounded-md px-2 py-1.5 data-highlighted:bg-accent-soft"
                    >
                      <span className="flex items-baseline gap-2">
                        <span className="flex-1 font-medium">{template.name}</span>
                        <span className="whitespace-nowrap text-muted tabular-nums">
                          {rows} {rows === 1 ? "row" : "rows"}
                        </span>
                        <MenuItemIndicator keepMounted className="size-3.5 self-center text-accent data-unchecked:invisible">
                          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5">
                            <path
                              d="M3 8.5 6.5 12 13 4.5"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </MenuItemIndicator>
                      </span>
                      <span className="block text-muted">{template.description}</span>
                    </MenuRadioItem>
                  )
                })}
            </MenuRadioGroup>
          )}
          <MenuSeparator className="my-1 h-px bg-line" />
          {/*
            The AGPL asks anyone hosting a modified version to offer its source:
            point `sourceUrl` at yours.
          */}
          <MenuItem
            value="source"
            render={<a href={sourceUrl} target="_blank" rel="noreferrer" />}
            className="cursor-default rounded-md px-2 py-1.5 data-highlighted:bg-accent-soft"
          >
            Source code (AGPL-3.0)
          </MenuItem>
        </div>
      </MenuContent>
    </Menu>
  )
}
