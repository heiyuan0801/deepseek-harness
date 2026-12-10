/**
 * ModelSelect: split-pane composer model picker with a left provider/group rail,
 * top search and refresh bar, filtered model list, and bottom stepped reasoning
 * effort slider.
 */
import { MenuSurface } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ChangeEvent, type CSSProperties, type FocusEvent, type KeyboardEvent,
} from 'react'
import clsx from 'clsx'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelReasoningEffort } from '@deepseek-ai/dsh-api-settings-controller/types'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCloseFillRegular,
  IconDataOutlineRegular, IconWarningOutlineRegular, StateDot, Tag, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { ModelLabelOwner, ModelMenuControls, ModelMenuPaneRef, ModelSelectInjected } from './slots.ts'
import css from './ModelSelect.module.css'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { orderModelProviders } from './provider-order.ts'
import { ProviderBrandIcon, resolveProviderBrand, type ProviderBrand } from './ProviderBrandIcon.tsx'

/** One dynamic effort row; undefined means preserve the provider default. */
interface EffortChoice {
  key: string
  effort: string | undefined
  label: string
}

const OFF_HIDDEN_PROVIDERS: ReadonlySet<string> = new Set(['deepseek-account', 'deepseek-official'])

function shortRailTag(groupName: string, index: number): string {
  const cleaned = groupName.replace(/^(?:deepseek|openai|chatgpt|claude|gemini|grok|glm|kimi|minimax|qwen)[\s_-]*/i, '').trim()
  const firstChar = cleaned.charAt(0)
  return firstChar !== '' ? firstChar : String(index + 1)
}

/**
 * Render the composer model seat with split-pane provider rail and reasoning slider.
 * @param props - owner share (locked) + injected face (shared directory store/verbs) + locale seat.
 * @returns the trigger button and portaled split-pane popover.
 */
export function ModelSelect(
  { locked, available, directory, load, select, resolveText, t, renderSlot, useMobile, useDocumentPortal }:
  ModelSelectInjected & Pick<PropsRuntime<'conversation.input.model'>, 'locked' | 'useMobile' | 'useDocumentPortal'> & PropsLocale<'model'>
    & Omit<PropsRenderSlots<'conversation.input.model.label' | 'conversation.input.model.options' | 'conversation.input.model.pane'>, 'SessionProvider'>,
) {
  const state = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const mobile = useMobile()
  const Portal = useDocumentPortal()
  const [open, setOpen] = useState(false)
  const [detailPane, setDetailPane] = useState<ModelMenuPaneRef | null>(null)
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null)
  const [selectionFocus, setSelectionFocus] = useState(false)
  const lastActionRef = useRef<'load' | 'select'>('load')
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()
  const anchorStyle: CSSProperties & Record<'--dsh-model-anchor', string> = {
    '--dsh-model-anchor': `--dsh-model-${id.replace(/[^\w-]/g, '')}`,
  }

  const accountProviderName = t('provider.account')
  const groups = useMemo(() => {
    const ordered = orderModelProviders(state.groups).map((group) => {
      const displayName = group.id === 'deepseek-account' ? accountProviderName : group.name
      const brand = resolveProviderBrand(group.id, displayName, group.models.map(m => m.id))
      return {
        ...group,
        brand,
        provider: { id: group.id, name: displayName },
      }
    })
    const brandCounts = new Map<ProviderBrand, number>()
    for (const group of ordered) brandCounts.set(group.brand, (brandCounts.get(group.brand) ?? 0) + 1)
    const brandSeen = new Map<ProviderBrand, number>()
    return ordered.map((group) => {
      const seen = brandSeen.get(group.brand) ?? 0
      brandSeen.set(group.brand, seen + 1)
      const duplicate = (brandCounts.get(group.brand) ?? 0) > 1
      return {
        ...group,
        railTag: duplicate ? shortRailTag(group.provider.name, seen) : undefined,
      }
    })
  }, [state.groups, accountProviderName])

  const choices = useMemo(() => groups.flatMap(group =>
    group.models.map(model => ({
      group,
      model,
      selection: {
        provider: group.id,
        model: model.id,
        ...model.reasoning?.defaultEffort === undefined
          ? {}
          : { reasoningEffort: model.reasoning.defaultEffort },
      } satisfies ModelSelection,
    }))), [groups])

  const selectedIndex = state.current === null
    ? -1
    : choices.findIndex(c => c.selection.provider === state.current?.provider && c.selection.model === state.current.model)
  const currentChoice = choices[selectedIndex]

  const activeGroupId = useMemo(() => {
    if (selectedGroupId !== null && groups.some(g => g.id === selectedGroupId)) return selectedGroupId
    if (state.current !== null && groups.some(g => g.id === state.current?.provider)) return state.current.provider
    return groups[0]?.id ?? null
  }, [selectedGroupId, groups, state.current])

  const trimmedQuery = query.trim()
  const groupIndexes = useMemo(() => groups.map(group => ({
    group,
    index: new TextSearchIndex(group.models, model => ({
      fuzzy: [model.name, model.id, group.provider.name],
      substring: [model.description, group.provider.name],
    })),
  })), [groups])

  const visibleGroups = useMemo(() => {
    if (trimmedQuery !== '') {
      return groupIndexes
        .map(({ group, index }) => ({ ...group, models: index.search(trimmedQuery) }))
        .filter(group => group.models.length > 0)
    }
    const active = groups.find(group => group.id === activeGroupId)
    return active === undefined ? [] : [active]
  }, [trimmedQuery, groupIndexes, groups, activeGroupId])

  const visibleModels = useMemo(() => visibleGroups.flatMap(group => group.models.map(model => ({
    provider: group.id,
    model: model.id,
  }))), [visibleGroups])

  const currentVisibleIndex = visibleModels.findIndex(item =>
    item.provider === state.current?.provider && item.model === state.current.model)
  const activeModelIndex = visibleModels.length === 0
    ? -1
    : Math.min(highlightedIndex ?? Math.max(0, currentVisibleIndex), visibleModels.length - 1)

  const reasoning = currentChoice?.model.reasoning
  const effectiveEffort = state.current?.reasoningEffort ?? reasoning?.defaultEffort
  const effortLabel = currentChoice === undefined
    ? undefined
    : reasoning === undefined
      ? state.retainedEffort
      : effectiveEffort === undefined
        ? t('effort.providerDefault')
        : reasoning.efforts.find(level => level.id === effectiveEffort)?.name ?? effectiveEffort

  const hidesOff = currentChoice !== undefined && OFF_HIDDEN_PROVIDERS.has(currentChoice.selection.provider)
  const effortChoices = useMemo<readonly EffortChoice[]>(() => {
    if (reasoning === undefined) return []
    const offered = hidesOff
      ? reasoning.efforts.filter(effort => effort.id !== 'off' || effort.id === reasoning.defaultEffort)
      : reasoning.efforts
    return [
      ...reasoning.defaultEffort === undefined
        ? [{ key: 'provider-default', effort: undefined, label: t('effort.providerDefault') }]
        : [],
      ...offered.map((effort: ModelReasoningEffort) => ({
        key: `effort:${effort.id}`,
        effort: effort.id,
        label: effort.name,
      })),
    ]
  }, [reasoning, hidesOff, t])

  const activeEffortIndex = useMemo(() => {
    if (effortChoices.length === 0) return -1
    const idx = effortChoices.findIndex(choice => choice.effort === effectiveEffort)
    return idx >= 0 ? idx : 0
  }, [effortChoices, effectiveEffort])

  const { pending } = state
  const busy = pending !== null

  const reload = useCallback((): void => {
    lastActionRef.current = 'load'
    load()
  }, [load])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node) === true) return
      if (menuRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
      setDetailPane(null)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('mousedown', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('mousedown', closeOutside)
    }
  }, [open])

  useEffect(() => {
    if (open && detailPane === null && !mobile) {
      queueMicrotask(() => { searchRef.current?.focus() })
    }
  }, [open, detailPane, mobile])

  useLayoutEffect(() => {
    if (open && detailPane === null && activeModelIndex >= 0) {
      itemRefs.current[activeModelIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [open, detailPane, activeModelIndex, visibleModels])

  const changeQuery = useCallback((next: string): void => {
    setQuery(next)
    setHighlightedIndex(0)
  }, [])

  const updateQuery = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    changeQuery(event.target.value)
  }, [changeQuery])

  const dismissToast = useCallback((): void => { setToast(null) }, [])

  if (!available) return null

  const show = (): void => {
    setSelectionFocus(false)
    triggerRef.current?.focus()
    setQuery('')
    setHighlightedIndex(null)
    setDetailPane(null)
    setSelectedGroupId(state.current?.provider ?? groups[0]?.id ?? null)
    setOpen(true)
    reload()
  }

  const close = (restoreFocus = false): void => {
    setOpen(false)
    setDetailPane(null)
    if (restoreFocus) queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const closeAfterSelection = (): void => {
    setSelectionFocus(true)
    close(true)
  }

  const settleSelection = (result: Awaited<ReturnType<ModelSelectInjected['select']>>): void => {
    if (result === undefined) return
    if (result.ok) {
      if (rootRef.current !== null) closeAfterSelection()
      return
    }
    const { error } = result
    toastSeq.current += 1
    setToast({
      seq: toastSeq.current,
      text: error.code === 'session/writer-held'
        ? t('error.sessionInUse')
        : t('error.action', { message: `${error.code}: ${error.message}` }),
    })
  }

  const submit = (selection: ModelSelection, keepOpen = false): void => {
    lastActionRef.current = 'select'
    setSelectionFocus(true)
    void select(selection).then((result) => {
      if (keepOpen && result?.ok) return
      settleSelection(result)
    })
  }

  const choose = (selection: ModelSelection): void => {
    if (state.current?.provider === selection.provider && state.current.model === selection.model) {
      closeAfterSelection()
      return
    }
    submit(selection)
  }

  const chooseEffort = (effort: string | undefined): void => {
    if (state.current === null || busy || effectiveEffort === effort) return
    const selection: ModelSelection = {
      provider: state.current.provider,
      model: state.current.model,
      ...effort === undefined ? {} : { reasoningEffort: effort },
    }
    submit(selection, true)
  }

  const controls: ModelMenuControls = {
    locked: locked || busy,
    dismiss: () => { close(true) },
    reportFailure: (message) => { setToast({ seq: ++toastSeq.current, text: message }) },
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      if (detailPane !== null) setDetailPane(null)
      else close(true)
      return
    }
    if (!open || detailPane !== null) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!busy && visibleModels.length > 0) {
        const direction = event.key === 'ArrowDown' ? 1 : -1
        const base = activeModelIndex < 0 ? 0 : activeModelIndex
        setHighlightedIndex((base + direction + visibleModels.length) % visibleModels.length)
      }
      return
    }
    if (event.key === 'Enter' && event.target === searchRef.current) {
      event.preventDefault()
      const highlighted = visibleModels[activeModelIndex]
      if (!busy && highlighted !== undefined) choose(highlighted)
    }
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    if (detailPane !== null && event.relatedTarget === null) return
    if (rootRef.current?.contains(event.relatedTarget) === true
      || menuRef.current?.contains(event.relatedTarget) === true) return
    close()
  }

  const waiting = currentChoice === undefined && state.status === 'loading'
  const modelLabel = waiting
    ? t('trigger.loading')
    : currentChoice?.model.name ?? t('trigger.fallback')
  const triggerLabel = effortLabel === undefined ? modelLabel : `${modelLabel} · ${effortLabel}`
  const triggerAria = waiting
    ? t('trigger.loading')
    : currentChoice === undefined
      ? t('trigger.selectAria')
      : effortLabel === undefined
        ? t('trigger.aria', { model: modelLabel })
        : t('trigger.ariaEffort', { model: modelLabel, effort: effortLabel })

  const renderModelLabel = (
    provider: ModelLabelOwner['provider'], model: ModelLabelOwner['model'],
    placement: ModelLabelOwner['placement'], selected: boolean,
  ) => (
    <span data-provider-id={provider.id} data-model-id={model.id}>
      {renderSlot('conversation.input.model.label', {
        provider, model, placement, selected,
      }, {
        fallback: model.badge === undefined ? model.name : (
          <span className={css.badgedName}>
            {placement === 'trigger' ? <><Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag>{' '}</> : null}
            <span className={css.badgedNameText}>{model.name}</span>
            {placement === 'trigger' ? null : <>{' '}<Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag></>}
          </span>
        ),
      })}
    </span>
  )

  let modelIndex = 0
  const effortPercent = effortChoices.length <= 1
    ? 100
    : (Math.max(0, activeEffortIndex) / (effortChoices.length - 1)) * 100
  const thumbLeft = effortChoices.length <= 1
    ? 'calc(100% - 11px)'
    : `calc(11px + (100% - 22px) * ${Math.max(0, activeEffortIndex) / (effortChoices.length - 1)})`
  const fillWidth = effortChoices.length <= 1
    ? '100%'
    : `calc(22px + (100% - 22px) * ${Math.max(0, activeEffortIndex) / (effortChoices.length - 1)})`

  return (
    <div
      ref={rootRef}
      className={css.root}
      onKeyDown={onRootKeyDown}
      onBlur={onBlur}
      onMouseDown={(event) => {
        const target = event.target as Partial<Element>
        if (target.closest?.('button') != null
          || (detailPane === null && menuRef.current?.contains(event.target as Node) === true
            && target.closest?.('a[href], input, select, textarea, [role="button"], [contenteditable], [tabindex]') === null)
        ) event.preventDefault()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={css.trigger}
        style={anchorStyle}
        aria-label={triggerAria}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        title={triggerLabel}
        aria-busy={busy}
        data-selection-focus={selectionFocus ? '' : undefined}
        onBlur={() => { setSelectionFocus(false) }}
        disabled={locked}
        onClick={() => { if (open) close(true); else show() }}
      >
        {currentChoice !== undefined
          ? <span className={css.triggerBrand}><ProviderBrandIcon brand={currentChoice.group.brand} size={16} /></span>
          : <IconDataOutlineRegular className={css.triggerIcon} size={16} />}
        <span className={css.triggerLabel}>
          {currentChoice === undefined ? modelLabel : renderModelLabel(currentChoice.group.provider, currentChoice.model, 'trigger', true)}
        </span>
        {effortLabel !== undefined && <span className={css.triggerEffort}>{effortLabel}</span>}
        {busy
          ? <StateDot state="ongoing" />
          : <IconChevronDownOutlineRegular className={clsx(css.chevron, open && css.chevronOpen)} />}
      </button>

      {open && <Portal>
        <MenuSurface
          ref={menuRef}
          data-model-menu=""
          id={`${id}-menu`}
          className={css.menu}
          style={anchorStyle}
          role="group"
          aria-label={detailPane !== null ? detailPane.title : t('menu.aria')}
          aria-busy={state.status === 'loading' || busy}
        >
          {detailPane !== null ? (
            <div className={clsx(css.detailPane, 'scrollable')}>
              {renderSlot('conversation.input.model.pane', controls, { entryKey: detailPane.key })}
            </div>
          ) : (
            <>
              {/* Top Search & Refresh Bar */}
              <div className={css.topBar}>
                <svg className={css.searchIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M16 16l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                <div className={css.searchInputWrap}>
                  <input
                    ref={searchRef}
                    type="text"
                    role="searchbox"
                    className={css.searchInput}
                    aria-label={t('search.placeholder')}
                    aria-controls={`${id}-models`}
                    aria-activedescendant={activeModelIndex < 0 ? undefined : `${id}-model-${activeModelIndex}`}
                    placeholder={t('search.placeholder')}
                    value={query}
                    readOnly={busy}
                    onChange={updateQuery}
                  />
                  {query !== '' && (
                    <button
                      type="button"
                      className={css.searchClear}
                      aria-label={t('search.clear')}
                      disabled={busy}
                      onClick={() => {
                        changeQuery('')
                        searchRef.current?.focus()
                      }}
                    >
                      <IconCloseFillRegular />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className={css.refreshBtn}
                  aria-label={t('action.reload')}
                  title={t('action.reload')}
                  disabled={state.status === 'loading'}
                  onClick={reload}
                >
                  <svg
                    className={clsx(state.status === 'loading' && css.refreshSpin)}
                    width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"
                  >
                    <path
                      d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"
                      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>

              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('action.reload')}</button>
                </div>
              )}
              {state.failures.map(failure => (
                <div className={css.warning} key={failure.id}>
                  <span>{t('warning.groupLoad', { name: failure.id === 'deepseek-account' ? t('provider.account') : failure.name, message: failure.message })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('action.reload')}</button>
                </div>
              ))}

              {/* Split Body: Left Provider/Group Rail + Right Model List */}
              <div className={css.splitBody}>
                {groups.length > 0 && (
                  <div className={clsx(css.rail, 'scrollable')} role="tablist" aria-orientation="vertical">
                    {groups.map((group) => {
                      const active = trimmedQuery === '' && group.id === activeGroupId
                      return (
                        <button
                          key={group.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          aria-label={group.provider.name}
                          title={group.provider.name}
                          className={clsx(css.railBtn, active && css.railBtnActive)}
                          onClick={() => {
                            setSelectedGroupId(group.id)
                            setQuery('')
                            setHighlightedIndex(null)
                          }}
                        >
                          <ProviderBrandIcon brand={group.brand} size={20} />
                          {group.railTag !== undefined && <span className={css.railTag}>{group.railTag}</span>}
                        </button>
                      )
                    })}
                  </div>
                )}

                <div
                  id={`${id}-models`}
                  className={clsx(css.listPane, 'scrollable')}
                  role="menu"
                  aria-label={t('menu.model')}
                >
                  {state.status === 'loading' && visibleGroups.length === 0 && (
                    <div className={css.status}>{t('status.loading')}</div>
                  )}
                  {visibleGroups.map(group => (
                    <div key={group.id}>
                      <div className={css.groupHeader}>
                        <span>{group.provider.name}</span>
                        <span>{group.models.length}</span>
                      </div>
                      {group.models.map((model) => {
                        const index = modelIndex++
                        const selected = state.current?.provider === group.id && state.current.model === model.id
                        return (
                          <button
                            ref={(node) => { itemRefs.current[index] = node }}
                            key={model.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            id={`${id}-model-${index}`}
                            title={model.name}
                            disabled={busy}
                            className={clsx(css.option, selected && css.selected, index === activeModelIndex && css.optionActive)}
                            onMouseMove={busy || index === activeModelIndex ? undefined : () => { setHighlightedIndex(index) }}
                            onClick={() => { choose({ provider: group.id, model: model.id }) }}
                          >
                            <span className={css.optionCopy}>
                              <span className={css.modelName}>{renderModelLabel(group.provider, model, 'option', selected)}</span>
                            </span>
                            <span className={css.check}>
                              {pending?.provider === group.id && pending.model === model.id
                                ? <StateDot state="ongoing" />
                                : selected ? <IconCheckOutlineRegular /> : null}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  ))}
                  {state.status === 'ready' && visibleGroups.length === 0 && (
                    <div className={css.empty} role="status">{t(choices.length === 0 ? 'empty.models' : 'search.empty')}</div>
                  )}
                </div>
              </div>

              {/* Bottom Stepped Reasoning Effort Slider */}
              {effortChoices.length > 0 && (
                <div className={css.effortBar} aria-label={t('menu.effort')}>
                  <span className={css.effortLabel}>{effortLabel}</span>
                  <div
                    className={css.effortTrack}
                    role="slider"
                    aria-label={t('menu.effort')}
                    aria-valuemin={0}
                    aria-valuemax={Math.max(0, effortChoices.length - 1)}
                    aria-valuenow={Math.max(0, activeEffortIndex)}
                    aria-valuetext={effortLabel}
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                        event.preventDefault()
                        const next = Math.min(effortChoices.length - 1, Math.max(0, activeEffortIndex) + 1)
                        const choice = effortChoices[next]
                        if (choice !== undefined) chooseEffort(choice.effort)
                      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                        event.preventDefault()
                        const next = Math.max(0, activeEffortIndex - 1)
                        const choice = effortChoices[next]
                        if (choice !== undefined) chooseEffort(choice.effort)
                      }
                    }}
                  >
                    <div className={css.effortFill} style={{ width: fillWidth }} data-percent={effortPercent} />
                    <div className={css.effortSteps}>
                      {effortChoices.map((level, stepIdx) => {
                        const filled = stepIdx <= activeEffortIndex
                        return (
                          <button
                            key={level.key}
                            type="button"
                            className={css.effortStepBtn}
                            title={level.label}
                            aria-label={level.label}
                            disabled={busy}
                            onClick={() => { chooseEffort(level.effort) }}
                          >
                            <span className={clsx(css.effortDot, filled && css.effortDotFilled)} />
                          </button>
                        )
                      })}
                    </div>
                    <div className={css.effortThumb} style={{ left: thumbLeft }} />
                  </div>
                </div>
              )}

              {/* Optional plugin options slot */}
              {renderSlot('conversation.input.model.options', {
                ...controls,
                openPane: (pane) => { setDetailPane(pane) },
              }) !== null && (
                <div className={css.optionsSlot}>
                  {renderSlot('conversation.input.model.options', {
                    ...controls,
                    openPane: (pane) => { setDetailPane(pane) },
                  })}
                </div>
              )}
            </>
          )}
        </MenuSurface>
      </Portal>}

      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutlineRegular />}
          anchor={rootRef.current?.closest<HTMLElement>('[data-composer-card]') ?? null}
          onDone={dismissToast}
        />
      )}
    </div>
  )
}
