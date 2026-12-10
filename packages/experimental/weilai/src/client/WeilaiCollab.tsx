/** Multi-model agent collaboration pill, modal workbench, and settings section. */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WeilaiCollabConfig, WeilaiCollabRole, WeilaiGroupSummary } from '../types.ts'
import type { WeilaiLocale, WeilaiLocaleKey } from './locales.ts'
import { useWeilai, type WeilaiClientStore } from './store.ts'
import css from './WeilaiCollab.module.css'

type CollabProps = WeilaiLocale & { store: WeilaiClientStore }

const ROLE_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/u
const ROUTE_VALUE_SEP = '\u0000'
const EFFORT_LEVELS: readonly { value: string | undefined; labelKey: WeilaiLocaleKey }[] = [
  { value: undefined, labelKey: 'collabEffortDefault' },
  { value: 'low', labelKey: 'collabEffortLow' },
  { value: 'medium', labelKey: 'collabEffortMedium' },
  { value: 'high', labelKey: 'collabEffortHigh' },
  { value: 'max', labelKey: 'collabEffortMax' },
]

function roleAccent(roleId: string): { bg: string; glyph: string } {
  switch (roleId) {
    case 'frontend': return { bg: 'linear-gradient(135deg, #3b82f6, #6366f1)', glyph: 'UI' }
    case 'backend': return { bg: 'linear-gradient(135deg, #10b981, #059669)', glyph: 'BE' }
    case 'researcher': return { bg: 'linear-gradient(135deg, #f59e0b, #ea580c)', glyph: 'RS' }
    case 'reviewer': return { bg: 'linear-gradient(135deg, #ec4899, #8b5cf6)', glyph: 'QA' }
    default: return { bg: 'linear-gradient(135deg, #6366f1, #8b5cf6)', glyph: roleId.slice(0, 2).toUpperCase() }
  }
}

function encodeRoute(provider?: string, model?: string): string {
  return provider && model ? `${provider}${ROUTE_VALUE_SEP}${model}` : ''
}

function decodeRoute(raw: string): { provider: string | undefined; model: string | undefined } {
  if (!raw) return { provider: undefined, model: undefined }
  const idx = raw.indexOf(ROUTE_VALUE_SEP)
  if (idx <= 0) return { provider: undefined, model: undefined }
  return { provider: raw.slice(0, idx), model: raw.slice(idx + 1) }
}

function CollabNetworkIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="4.2" r="2.3" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="4.5" cy="14.8" r="2.2" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="15.5" cy="14.8" r="2.2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M8.8 6.2L5.6 12.8M11.2 6.2L14.4 12.8M7 14.8H13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function SparklesIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M10 2.5L11.8 7.5L16.8 9.3L11.8 11.1L10 16.1L8.2 11.1L3.2 9.3L8.2 7.5L10 2.5Z"
        stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"
      />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 4.5h10M6 4.5V3.3c0-.44.36-.8.8-.8h2.4c.44 0 .8.36.8.8v1.2M4.5 4.5l.6 8.1c.04.5.46.9.96.9h3.88c.5 0 .92-.4.96-.9l.6-8.1"
        stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round"
      />
    </svg>
  )
}

function Switch({ checked, small, label, disabled, value, onToggle }: {
  checked: boolean
  small?: boolean
  label: string
  disabled?: boolean
  value?: string
  onToggle: (value?: string) => void
}) {
  const handleClick = useCallback(() => {
    onToggle(value)
  }, [onToggle, value])
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={small ? `${css.switchBtn} ${css.switchBtnSm}` : css.switchBtn}
      data-checked={checked}
      onClick={handleClick}
    >
      <span className={css.switchThumb} />
    </button>
  )
}

function findGroupName(routes: readonly WeilaiGroupSummary[], provider?: string): string | undefined {
  if (!provider) return undefined
  return routes.find(route => route.provider === provider)?.displayName
}

function isRouteActive(routes: readonly WeilaiGroupSummary[], provider?: string, model?: string): boolean {
  if (!provider || !model) return false
  return routes.some(route => route.provider === provider && route.models.includes(model))
}

function WeilaiCollabWorkbench({ store, t, variant, onClose }: CollabProps & {
  variant: 'modal' | 'settings'
  onClose?: () => void
}) {
  const state = useWeilai(store)
  const serverConfig = state.collab?.config
  const routes = state.collab?.availableRoutes ?? state.status?.groups ?? []
  const busy = state.loading.collab === true

  const [draft, setDraft] = useState<WeilaiCollabConfig | undefined>(serverConfig)
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<WeilaiLocaleKey>()
  const [adding, setAdding] = useState(false)
  const [newId, setNewId] = useState('')
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [formError, setFormError] = useState<WeilaiLocaleKey>()

  useEffect(() => {
    if (state.collab === undefined) void store.loadCollab()
  }, [state.collab, store])

  useEffect(() => {
    if (serverConfig !== undefined && !dirty) setDraft(serverConfig)
  }, [serverConfig, dirty])

  const current: WeilaiCollabConfig = draft ?? serverConfig ?? { enabled: false, autoTeamMode: true, roles: [] }
  const enabledRoles = useMemo(() => current.roles.filter(role => role.enabled), [current.roles])

  const mutateDraft = useCallback((updater: (prev: WeilaiCollabConfig) => WeilaiCollabConfig) => {
    setDraft(prev => updater(prev ?? serverConfig ?? { enabled: false, autoTeamMode: true, roles: [] }))
    setDirty(true)
    setNotice(undefined)
  }, [serverConfig])

  const toggleMaster = useCallback(async () => {
    const next: WeilaiCollabConfig = { ...current, enabled: !current.enabled }
    setDraft(next)
    setDirty(false)
    setNotice(undefined)
    const saved = await store.saveCollab(next)
    if (saved !== undefined) {
      setDraft(saved.config)
      setNotice('collabSaved')
    }
  }, [current, store])

  const onToggleMaster = useCallback(() => {
    void toggleMaster()
  }, [toggleMaster])

  const toggleAutoTeam = useCallback(() => {
    mutateDraft(prev => ({ ...prev, autoTeamMode: !prev.autoTeamMode }))
  }, [mutateDraft])

  const handleToggleRole = useCallback((roleId?: string) => {
    if (!roleId) return
    mutateDraft(prev => ({
      ...prev,
      roles: prev.roles.map(role => role.id === roleId ? { ...role, enabled: !role.enabled } : role),
    }))
  }, [mutateDraft])

  const updateRole = useCallback((roleId: string, patch: Partial<WeilaiCollabRole>) => {
    mutateDraft(prev => ({
      ...prev,
      roles: prev.roles.map(role => role.id === roleId ? { ...role, ...patch } : role),
    }))
  }, [mutateDraft])

  const removeRole = useCallback((roleId: string) => {
    mutateDraft(prev => ({
      ...prev,
      roles: prev.roles.filter(role => role.id !== roleId),
    }))
  }, [mutateDraft])

  const handleSave = useCallback(async () => {
    const cleaned: WeilaiCollabConfig = {
      ...current,
      roles: current.roles.map(role => ({
        ...role,
        name: role.name.trim() || role.id,
        description: role.description.trim(),
      })),
    }
    const saved = await store.saveCollab(cleaned)
    if (saved !== undefined) {
      setDraft(saved.config)
      setDirty(false)
      setNotice('collabSaved')
    }
  }, [current, store])

  const handleAutoAssign = useCallback(async () => {
    if (dirty) {
      const saved = await store.saveCollab(current)
      if (saved === undefined) return
    }
    const assigned = await store.autoAssignCollab()
    if (assigned !== undefined) {
      setDraft(assigned.config)
      setDirty(false)
      setNotice('collabAutoAssigned')
    }
  }, [current, dirty, store])

  const handleAddRole = useCallback(() => {
    const normalizedId = newId.trim().toLowerCase().replace(/\s+/g, '-')
    if (!ROLE_ID_PATTERN.test(normalizedId) || normalizedId === 'lead') {
      setFormError('collabInvalidRoleId')
      return
    }
    if (current.roles.some(role => role.id === normalizedId)) {
      setFormError('collabDuplicateRoleId')
      return
    }
    const role: WeilaiCollabRole = {
      id: normalizedId,
      name: newName.trim() || normalizedId,
      description: newDesc.trim() || `Specialist responsible for ${normalizedId} tasks.`,
      enabled: true,
    }
    mutateDraft(prev => ({ ...prev, roles: [...prev.roles, role] }))
    setNewId('')
    setNewName('')
    setNewDesc('')
    setFormError(undefined)
    setAdding(false)
  }, [current.roles, mutateDraft, newDesc, newId, newName])

  const body = (
    <>
      <div className={css.controlCard}>
        <div className={css.switchRow}>
          <div className={css.switchCopy}>
            <span className={css.switchTitle}>{t('collabMasterLabel')}</span>
            <span className={css.switchHint}>{t('collabMasterHint')}</span>
          </div>
          <Switch checked={current.enabled} label={t('collabMasterLabel')} disabled={busy} onToggle={onToggleMaster} />
        </div>
        <div className={css.controlDivider} />
        <div className={css.controlFooter}>
          <div className={css.switchRow} style={{ flex: '1 1 240px' }}>
            <div className={css.switchCopy}>
              <span className={css.switchTitle}>{t('collabTeamLabel')}</span>
              <span className={css.switchHint}>{t('collabTeamHint')}</span>
            </div>
            <Switch checked={current.autoTeamMode} small label={t('collabTeamLabel')} disabled={busy} onToggle={toggleAutoTeam} />
          </div>
          <button
            type="button"
            className={css.autoAssignBtn}
            disabled={busy || routes.length === 0}
            onClick={() => { void handleAutoAssign() }}
          >
            <SparklesIcon />
            <span>{t('collabAutoAssign')}</span>
          </button>
        </div>
      </div>

      <div className={css.topologyCard}>
        <span className={css.topologyLead}>
          <CollabNetworkIcon size={13} />
          <span>{t('collabTopologyLead')}</span>
        </span>
        <span className={css.topologyArrow} aria-hidden="true">→</span>
        {enabledRoles.length === 0 ? (
          <p className={css.topologyEmpty}>{t('collabTopologyEmpty')}</p>
        ) : enabledRoles.map((role) => {
          const accent = roleAccent(role.id)
          const groupName = findGroupName(routes, role.provider)
          const modelLabel = role.provider && role.model
            ? (groupName ? `${groupName} · ${role.model}` : role.model)
            : t('collabInheritLead')
          return (
            <span key={role.id} className={css.topologyChip}>
              <span className={css.topologyDot} style={{ background: accent.bg }} />
              <span className={css.topologyRoleName}>{role.name}</span>
              <span className={css.topologyModel}>{modelLabel}</span>
            </span>
          )
        })}
      </div>

      {routes.length === 0 && <p className={css.hintBanner}>{t('collabNoRoutesHint')}</p>}

      <div className={css.rosterHeader}>
        <h3 className={css.rosterTitle}>
          {t('collabRolesHeading', { enabled: enabledRoles.length, total: current.roles.length })}
        </h3>
        {current.roles.length < 12 && !adding && (
          <button type="button" className={css.addRoleBtn} onClick={() => { setAdding(true); setFormError(undefined) }}>
            <span>+ {t('collabAddRole')}</span>
          </button>
        )}
      </div>

      {adding && (
        <div className={css.createCard}>
          <div className={css.createRow}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('collabNewId')}</span>
              <input
                className={css.textInput}
                value={newId}
                placeholder="qa-tester"
                onChange={(event: ChangeEvent<HTMLInputElement>) => { setNewId(event.target.value); setFormError(undefined) }}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('collabNewName')}</span>
              <input
                className={css.textInput}
                value={newName}
                placeholder="QA & 测试专家"
                onChange={(event: ChangeEvent<HTMLInputElement>) => { setNewName(event.target.value) }}
              />
            </label>
          </div>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('collabNewDesc')}</span>
            <textarea
              className={css.descInput}
              rows={2}
              value={newDesc}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { setNewDesc(event.target.value) }}
            />
          </label>
          {formError && <p className={css.errorBanner}>{t(formError)}</p>}
          <div className={css.createActions}>
            <button type="button" className={css.ghostBtn} onClick={() => { setAdding(false); setFormError(undefined) }}>
              {t('collabCancel')}
            </button>
            <button type="button" className={css.primaryBtn} onClick={handleAddRole}>
              {t('collabCreateRole')}
            </button>
          </div>
        </div>
      )}

      <div className={css.roleList}>
        {current.roles.map((role) => {
          const accent = roleAccent(role.id)
          const selectedValue = encodeRoute(role.provider, role.model)
          const hasOfflineRoute = selectedValue !== '' && !isRouteActive(routes, role.provider, role.model)
          return (
            <div key={role.id} className={css.roleCard} data-enabled={role.enabled}>
              <div className={css.roleTop}>
                <span className={css.roleBadge} style={{ background: accent.bg }}>{accent.glyph}</span>
                <input
                  className={css.roleNameInput}
                  aria-label={t('collabRoleName')}
                  value={role.name}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => { updateRole(role.id, { name: event.target.value }) }}
                />
                <span className={css.roleIdTag}>@{role.id}</span>
                <Switch
                  checked={role.enabled}
                  small
                  value={role.id}
                  label={role.enabled ? t('collabRoleEnabled') : t('collabRoleDisabled')}
                  onToggle={handleToggleRole}
                />
                <button
                  type="button"
                  className={css.deleteBtn}
                  title={t('collabDeleteRole')}
                  aria-label={t('collabDeleteRole')}
                  onClick={() => { removeRole(role.id) }}
                >
                  <TrashIcon />
                </button>
              </div>

              <textarea
                className={css.descInput}
                rows={2}
                aria-label={t('collabRoleDesc')}
                value={role.description}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { updateRole(role.id, { description: event.target.value }) }}
              />

              <div className={css.roleControls}>
                <label className={css.field}>
                  <span className={css.fieldLabel}>{t('collabRoleModel')}</span>
                  <select
                    className={css.select}
                    value={selectedValue}
                    onChange={(event: ChangeEvent<HTMLSelectElement>) => { updateRole(role.id, decodeRoute(event.target.value)) }}
                  >
                    <option value="">{t('collabInheritLead')}</option>
                    {hasOfflineRoute && (
                      <option value={selectedValue}>
                        {t('collabRouteUnavailable', { model: role.model ?? '' })}
                      </option>
                    )}
                    {routes.map(group => (
                      <optgroup key={group.provider} label={group.displayName}>
                        {group.models.map(modelId => (
                          <option key={`${group.provider}:${modelId}`} value={encodeRoute(group.provider, modelId)}>
                            {`${group.displayName} - ${modelId}`}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>

                <div className={css.field}>
                  <span className={css.fieldLabel}>{t('collabRoleEffort')}</span>
                  <div className={css.effortGroup} role="group" aria-label={t('collabRoleEffort')}>
                    {EFFORT_LEVELS.map(level => (
                      <button
                        key={level.labelKey}
                        type="button"
                        className={css.effortBtn}
                        data-active={role.reasoningEffort === level.value}
                        onClick={() => { updateRole(role.id, { reasoningEffort: level.value }) }}
                      >
                        {t(level.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {notice && <p className={css.noticeBanner}>{t(notice)}</p>}
      {state.error.collab && <p className={css.errorBanner}>{t(state.error.collab)}</p>}
    </>
  )

  if (variant === 'settings') {
    return (
      <div className={css.settingsBody}>
        {body}
        <div className={css.settingsFooter}>
          <button type="button" className={css.primaryBtn} disabled={busy || !dirty} onClick={() => { void handleSave() }}>
            {t('collabSave')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={css.modalShell}>
      <div className={css.heroHeader}>
        {onClose && (
          <button type="button" className={css.closeBtn} aria-label={t('close')} onClick={onClose}>
            <CloseIcon />
          </button>
        )}
        <div className={css.brandRow}>
          <span className={css.emblem}><CollabNetworkIcon size={20} /></span>
          <div>
            <h2 className={css.heroTitle}>{t('collabTitle')}</h2>
            <p className={css.heroSubtitle}>{t('collabSubtitle')}</p>
          </div>
        </div>
      </div>
      <div className={css.scrollBody}>{body}</div>
      <div className={css.modalFooter}>
        {onClose && (
          <button type="button" className={css.ghostBtn} onClick={onClose}>
            {t('close')}
          </button>
        )}
        <button type="button" className={css.primaryBtn} disabled={busy || !dirty} onClick={() => { void handleSave() }}>
          {t('collabSave')}
        </button>
      </div>
    </div>
  )
}

/**
 * Compact composer toolbar pill showing multi-model collaboration status and opening its workbench.
 * @param props - shared WeiLai store and locale translator.
 * @returns toolbar button element.
 */
export function WeilaiCollabComposerPill({ store, t }: CollabProps) {
  const state = useWeilai(store)
  const enabled = state.collab?.config.enabled === true
  const activeCount = state.collab?.config.roles.filter(role => role.enabled).length ?? 0

  return (
    <button
      type="button"
      className={enabled ? `${css.composerPill} ${css.composerPillActive}` : css.composerPill}
      title={t('collabPillTitle')}
      aria-label={t('collabPillTitle')}
      aria-pressed={enabled}
      onClick={store.openCollab}
    >
      {enabled ? <span className={css.liveDot} /> : <CollabNetworkIcon size={14} />}
      <span>{enabled ? t('collabPillOn', { count: activeCount }) : t('collabPillOff')}</span>
    </button>
  )
}

/**
 * Global modal workbench for configuring multi-model specialist collaboration.
 * @param props - shared WeiLai store and locale translator.
 * @returns modal overlay when open, otherwise null.
 */
export function WeilaiCollabModal({ store, t }: CollabProps) {
  const state = useWeilai(store)
  return (
    <Modal open={state.collabOpen} headless onClose={store.closeCollab} title={t('collabTitle')} className={css.dialog ?? ''}>
      <WeilaiCollabWorkbench store={store} t={t} variant="modal" onClose={store.closeCollab} />
    </Modal>
  )
}

/**
 * Settings section for managing multi-model specialist assignments.
 * @param props - shared WeiLai store and locale translator.
 * @returns inline settings panel.
 */
export function WeilaiCollabSection({ store, t }: CollabProps) {
  return <WeilaiCollabWorkbench store={store} t={t} variant="settings" />
}
