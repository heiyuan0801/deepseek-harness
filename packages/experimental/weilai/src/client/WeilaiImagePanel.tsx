/** Creative Image Studio matching the airy centered prompt canvas with ratio, quality, count and history. */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type SubmitEvent } from 'react'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { WEILAI_DEFAULT_IMAGE_MODELS, WEILAI_IMAGE_MAX_BYTES, type WeilaiImageHistoryEntry } from '../types.ts'
import type { WeilaiLocale, WeilaiLocaleKey } from './locales.ts'
import { useWeilai, type WeilaiClientStore } from './store.ts'
import css from './WeilaiImagePanel.module.css'

const ASPECT_RATIOS = ['auto', '1:1', '3:2', '2:3', '16:9', '9:16'] as const
const QUALITIES = ['auto', 'low', 'medium', 'high'] as const
const COUNTS = [1, 2, 3, 4] as const
const SUPPORTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']

type StudioTab = 'generate' | 'edit' | 'gallery'

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Unexpected image data'))
    }
    reader.onerror = () => { reject(reader.error ?? new Error('Could not read image data')) }
    reader.readAsDataURL(blob)
  })
}

/** @param props - sidebar icon size. @returns a picture glyph. */
export function WeilaiImageIcon({ size }: SidebarPanelIconOwnerProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m3.5 17 4.5-4 3.3 3 4.3-5 4.9 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** @param props - live WeiLai state and localized labels. @returns the creative image studio workspace. */
export function WeilaiImagePanel({ store, t }: WeilaiLocale & { store: WeilaiClientStore }) {
  const state = useWeilai(store)
  const config = state.status?.config
  const signedIn = config != null
  const server = config?.baseUrl
  const accountId = config?.mode === 'account' ? config.user.id : undefined

  const [tab, setTab] = useState<StudioTab>('generate')
  const [modelOverride, setModel] = useState('')
  const model = modelOverride || config?.defaultImageModel || state.imageModels[0] || WEILAI_DEFAULT_IMAGE_MODELS[0]
  const [aspectRatio, setAspectRatio] = useState<(typeof ASPECT_RATIOS)[number]>('1:1')
  const [quality, setQuality] = useState<(typeof QUALITIES)[number]>('auto')
  const [count, setCount] = useState<(typeof COUNTS)[number]>(1)
  const [prompt, setPrompt] = useState('')
  const [source, setSource] = useState('')
  const [mask, setMask] = useState('')
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState<WeilaiLocaleKey>()
  const [openMenu, setOpenMenu] = useState<'model' | 'params' | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const sourceInputRef = useRef<HTMLInputElement>(null)
  const maskInputRef = useRef<HTMLInputElement>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const busy = state.loading.image === true

  useEffect(() => {
    void store.loadImageHistory()
  }, [store])

  useEffect(() => {
    if (signedIn) void store.loadImageModels()
  }, [store, signedIn, server, accountId])

  useEffect(() => {
    if (openMenu === null) return
    const closeOutside = (event: MouseEvent): void => {
      if (menuWrapRef.current?.contains(event.target as Node) === true) return
      setOpenMenu(null)
    }
    document.addEventListener('mousedown', closeOutside)
    return () => { document.removeEventListener('mousedown', closeOutside) }
  }, [openMenu])

  const loadImageBlob = useCallback(async (loader: () => Promise<Blob>, target: 'source' | 'mask') => {
    setFileError(undefined)
    setReading(true)
    try {
      const blob = await loader()
      if (blob.size === 0 || blob.size > WEILAI_IMAGE_MAX_BYTES || !SUPPORTED_TYPES.includes(blob.type)) {
        setFileError('invalidFile')
        return
      }
      const encoded = await readBlobAsDataUrl(blob)
      if (target === 'mask') {
        setMask(encoded)
      } else {
        setMask('')
        setSource(encoded)
        setTab('edit')
      }
    } catch (_readFailed) {
      setFileError('fileReadFailed')
    } finally {
      setReading(false)
    }
  }, [])

  const onFileSelected = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    const kind = event.currentTarget.dataset.kind === 'mask' ? 'mask' : 'source'
    event.currentTarget.value = ''
    if (file !== undefined) void loadImageBlob(() => Promise.resolve(file), kind)
  }, [loadImageBlob])

  const reuseImage = useCallback((previewUrl: string) => {
    setHistoryOpen(false)
    void loadImageBlob(() => store.api.readImage(previewUrl), 'source')
  }, [loadImageBlob, store])

  const copyPrompt = useCallback((entry: WeilaiImageHistoryEntry) => {
    const text = entry.revisedPrompt || entry.prompt
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedId(entry.filename)
      window.setTimeout(() => { setCopiedId(current => (current === entry.filename ? null : current)) }, 1600)
    }).catch((_clipError: unknown) => undefined)
  }, [])

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    setOpenMenu(null)
    if (!signedIn) {
      store.openLogin()
      return
    }
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt || reading || busy) return
    const isEdit = tab === 'edit' || source !== ''
    const baseParams = { model, prompt: cleanPrompt, aspectRatio, quality, n: count }
    if (isEdit && source !== '') {
      void store.editImage({ ...baseParams, image: source, mask: mask || undefined })
    } else {
      void store.generateImage(baseParams)
    }
  }

  const allModels = [...new Set([...state.imageModels, ...WEILAI_DEFAULT_IMAGE_MODELS, model])]
  const ratioDisplay = aspectRatio === 'auto' ? t('auto') : aspectRatio
  const qualityDisplay = t(quality)
  const paramsSummary = t('countSummary', { ratio: ratioDisplay, quality: qualityDisplay, count: String(count) })
  const error = fileError ?? state.error.image
  const displayedItems: readonly WeilaiImageHistoryEntry[] = state.history.length > 0
    ? state.history
    : state.gallery.map(item => ({
      ...item, id: item.filename, mode: 'generate', model, prompt, createdAt: Date.now(),
    }))

  const renderCreationCard = (entry: WeilaiImageHistoryEntry) => (
    <article key={entry.filename} className={css.imageCard}>
      <button type="button" className={css.imageFrame} onClick={() => { setLightboxUrl(entry.previewUrl) }}>
        <img src={entry.previewUrl} alt={entry.prompt || t('resultPreview')} loading="lazy" />
      </button>
      <div className={css.cardMeta}>
        {(entry.revisedPrompt || entry.prompt) && (
          <p className={css.cardPrompt} title={entry.revisedPrompt || entry.prompt}>
            {entry.revisedPrompt || entry.prompt}
          </p>
        )}
        <div className={css.cardActions}>
          <a className={css.cardBtn} href={entry.previewUrl} download={entry.filename}>{t('download')}</a>
          <button type="button" className={css.cardBtn} onClick={() => { reuseImage(entry.previewUrl) }}>
            {t('reuseImage')}
          </button>
          {(entry.revisedPrompt || entry.prompt) && (
            <button type="button" className={css.cardBtn} onClick={() => { copyPrompt(entry) }}>
              {copiedId === entry.filename ? t('copied') : t('copyPrompt')}
            </button>
          )}
          <button
            type="button"
            className={`${css.cardBtn} ${css.cardBtnDanger}`}
            onClick={() => { void store.deleteImageHistory(entry.filename) }}
          >
            {t('deleteImage')}
          </button>
        </div>
      </div>
    </article>
  )

  return (
    <div className={css.canvas}>
      <input ref={sourceInputRef} type="file" accept={SUPPORTED_TYPES.join(',')} data-kind="source"
        className={css.hiddenInput} onChange={onFileSelected} />
      <input ref={maskInputRef} type="file" accept={SUPPORTED_TYPES.join(',')} data-kind="mask"
        className={css.hiddenInput} onChange={onFileSelected} />

      <div className={css.topActions}>
        <button type="button" className={css.historyBtn} onClick={() => { setHistoryOpen(true); void store.loadImageHistory() }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 7.5V12l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{t('historyTitle')}</span>
          {displayedItems.length > 0 && <span className={css.tabBadge}>{displayedItems.length}</span>}
        </button>
      </div>

      <div className={css.container}>
        <header className={css.hero}>
          <h1 className={css.heroTitle}>{t('studioHeroTitle')}</h1>
          <p className={css.heroSubtitle}>{t('studioHeroSubtitle')}</p>
        </header>

        {/* Centered Frosted Pill Mode Switcher */}
        <div className={css.modeTabs} role="tablist" aria-label={t('imageMode')}>
          <button
            type="button" role="tab" aria-selected={tab === 'generate'}
            className={`${css.modeTab} ${tab === 'generate' ? css.modeTabActive : ''}`}
            onClick={() => { setTab('generate') }}
          >
            <WeilaiImageIcon size={15} active={tab === 'generate'} />
            <span>{t('tabGenerate')}</span>
          </button>
          <button
            type="button" role="tab" aria-selected={tab === 'edit'}
            className={`${css.modeTab} ${tab === 'edit' ? css.modeTabActive : ''}`}
            onClick={() => { setTab('edit') }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M12 20h9M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{t('tabEdit')}</span>
          </button>
          <button
            type="button" role="tab" aria-selected={tab === 'gallery'}
            className={`${css.modeTab} ${tab === 'gallery' ? css.modeTabActive : ''}`}
            onClick={() => { setTab('gallery'); void store.loadImageHistory() }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
              <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
              <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
              <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
            </svg>
            <span>{t('tabGallery')}</span>
            {displayedItems.length > 0 && <span className={css.tabBadge}>{displayedItems.length}</span>}
          </button>
        </div>

        {/* Floating Composer Card */}
        {tab !== 'gallery' && (
          <>
            <form className={css.composer} onSubmit={handleSubmit} aria-busy={busy || reading}>
              <textarea
                className={css.promptInput}
                rows={3}
                value={prompt}
                placeholder={tab === 'edit' ? t('editPromptPlaceholder') : t('promptPlaceholder')}
                onChange={(event) => { setPrompt(event.target.value) }}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
              />

              {/* Reference Image & Mask Chips */}
              <div className={css.attachmentsRow}>
                <button
                  type="button"
                  className={css.attachPill}
                  disabled={busy || reading}
                  onClick={() => { sourceInputRef.current?.click() }}
                >
                  <span>+</span>
                  <span>{t('addReference')}</span>
                </button>
                {source !== '' && (
                  <span className={css.refThumb}>
                    <img src={source} alt={t('sourcePreview')} />
                    <span>{t('sourceImage')}</span>
                    <button
                      type="button" className={css.refRemove} aria-label={t('clearSource')}
                      onClick={() => { setSource(''); setMask('') }}
                    >×</button>
                  </span>
                )}
                {(tab === 'edit' || source !== '') && (
                  <button
                    type="button"
                    className={css.attachPill}
                    disabled={busy || reading || source === ''}
                    onClick={() => { maskInputRef.current?.click() }}
                  >
                    <span>+</span>
                    <span>{t('addMask')}</span>
                  </button>
                )}
                {mask !== '' && (
                  <span className={css.refThumb}>
                    <img src={mask} alt={t('maskPreview')} />
                    <span>{t('addMask')}</span>
                    <button
                      type="button" className={css.refRemove} aria-label={t('clearMask')}
                      onClick={() => { setMask('') }}
                    >×</button>
                  </span>
                )}
              </div>

              {error !== undefined && <div className={css.errorBox} role="alert">{t(error)}</div>}

              {/* Bottom Control Bar: Model Pill + Ratio/Quality/Count Pill + Gradient CTA */}
              <div className={css.composerFooter} ref={menuWrapRef}>
                <div className={css.footerPills}>
                  <div className={css.popoverAnchor}>
                    <button
                      type="button"
                      className={css.selectorPill}
                      aria-expanded={openMenu === 'model'}
                      onClick={() => { setOpenMenu(current => (current === 'model' ? null : 'model')) }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z" strokeLinejoin="round" />
                      </svg>
                      <span>{model}</span>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    {openMenu === 'model' && (
                      <div className={css.popoverCard} role="listbox" aria-label={t('model')}>
                        <p className={css.popoverSectionTitle}>{t('model')}</p>
                        <div className={css.modelList}>
                          {allModels.map(id => (
                            <button
                              key={id} type="button"
                              className={`${css.modelRow} ${id === model ? css.modelRowActive : ''}`}
                              onClick={() => { setModel(id); setOpenMenu(null) }}
                            >
                              <span>{id}</span>
                              {id === model && <span>✓</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className={css.popoverAnchor}>
                    <button
                      type="button"
                      className={css.selectorPill}
                      aria-expanded={openMenu === 'params'}
                      onClick={() => { setOpenMenu(current => (current === 'params' ? null : 'params')) }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <rect x="3" y="5" width="18" height="14" rx="2.5" />
                        <path d="M8 9v6M16 9v6" strokeLinecap="round" />
                      </svg>
                      <span>{paramsSummary}</span>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    {openMenu === 'params' && (
                      <div className={css.popoverCard}>
                        <div>
                          <p className={css.popoverSectionTitle}>{t('aspectRatio')}</p>
                          <div className={css.optionGrid}>
                            {ASPECT_RATIOS.map(value => (
                              <button
                                key={value} type="button"
                                className={`${css.optionChip} ${aspectRatio === value ? css.optionChipActive : ''}`}
                                onClick={() => { setAspectRatio(value) }}
                              >
                                {value === 'auto' ? t('auto') : value}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div>
                          <p className={css.popoverSectionTitle}>{t('quality')}</p>
                          <div className={css.optionGrid}>
                            {QUALITIES.map(value => (
                              <button
                                key={value} type="button"
                                className={`${css.optionChip} ${quality === value ? css.optionChipActive : ''}`}
                                onClick={() => { setQuality(value) }}
                              >
                                {t(value)}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div>
                          <p className={css.popoverSectionTitle}>{t('count')}</p>
                          <div className={css.optionGrid}>
                            {COUNTS.map(n => (
                              <button
                                key={n} type="button"
                                className={`${css.optionChip} ${count === n ? css.optionChipActive : ''}`}
                                onClick={() => { setCount(n) }}
                              >
                                {t('countOption', { n: String(n) })}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="submit"
                  className={css.createBtn}
                  disabled={signedIn && (busy || reading || !prompt.trim() || (tab === 'edit' && source === ''))}
                >
                  {busy || reading ? <span className={css.spinner} aria-hidden="true" /> : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M12 2l2.1 6.4L20.5 10.5l-6.4 2.1L12 19l-2.1-6.4-6.4-2.1 6.4-2.1L12 2Z" />
                    </svg>
                  )}
                  <span>
                    {!signedIn ? t('signIn') : busy || reading ? t('working') : tab === 'edit' || source !== '' ? t('editAction') : t('generateAction')}
                  </span>
                </button>
              </div>
            </form>

            {/* 4 Quick-Start Inspiration Cards */}
            <div className={css.startersGrid}>
              <button type="button" className={css.starterCard} onClick={() => { setTab('generate'); setPrompt(t('starterOnePrompt')) }}>
                <span className={css.starterIcon}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 15l5-4 4 3 4-5 5 6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span className={css.starterBody}>
                  <span className={css.starterTitle}>{t('starterOneTitle')}</span>
                  <span className={css.starterDesc}>{t('starterOneDesc')}</span>
                </span>
              </button>
              <button type="button" className={css.starterCard} onClick={() => { setTab('edit'); sourceInputRef.current?.click() }}>
                <span className={css.starterIcon}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span className={css.starterBody}>
                  <span className={css.starterTitle}>{t('starterTwoTitle')}</span>
                  <span className={css.starterDesc}>{t('starterTwoDesc')}</span>
                </span>
              </button>
              <button type="button" className={css.starterCard} onClick={() => { setTab('generate'); setPrompt(t('starterThreePrompt')) }}>
                <span className={css.starterIcon}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <rect x="4" y="3" width="16" height="18" rx="2.5" /><path d="M8 8h8M8 12h5" strokeLinecap="round" />
                  </svg>
                </span>
                <span className={css.starterBody}>
                  <span className={css.starterTitle}>{t('starterThreeTitle')}</span>
                  <span className={css.starterDesc}>{t('starterThreeDesc')}</span>
                </span>
              </button>
              <button type="button" className={css.starterCard} onClick={() => { setTab('generate'); setPrompt(t('starterFourPrompt')) }}>
                <span className={css.starterIcon}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z" strokeLinejoin="round" />
                  </svg>
                </span>
                <span className={css.starterBody}>
                  <span className={css.starterTitle}>{t('starterFourTitle')}</span>
                  <span className={css.starterDesc}>{t('starterFourDesc')}</span>
                </span>
              </button>
            </div>
          </>
        )}

        {/* Creations Grid */}
        {(tab === 'gallery' || displayedItems.length > 0) && (
          <section className={css.resultsSection}>
            <div className={css.resultsHeader}>
              <h3>{t('gallery')}</h3>
            </div>
            {displayedItems.length === 0 ? (
              <div className={css.emptyState}>{t('emptyGallery')}</div>
            ) : (
              <div className={css.galleryGrid}>
                {(tab === 'gallery' ? displayedItems : displayedItems.slice(0, 8)).map(renderCreationCard)}
              </div>
            )}
          </section>
        )}
      </div>

      {/* History Slide-over Drawer */}
      {historyOpen && (
        <div className={css.drawerBackdrop} onClick={() => { setHistoryOpen(false) }}>
          <aside className={css.drawer} onClick={(event) => { event.stopPropagation() }}>
            <div className={css.drawerHeader}>
              <h3>{t('historyTitle')}</h3>
              <button type="button" className={css.cardBtn} onClick={() => { setHistoryOpen(false) }}>{t('close')}</button>
            </div>
            <div className={css.drawerBody}>
              {displayedItems.length === 0 ? (
                <div className={css.emptyState}>{t('historyEmpty')}</div>
              ) : (
                displayedItems.map(renderCreationCard)
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Fullscreen Lightbox Preview */}
      {lightboxUrl !== null && (
        <div className={css.lightbox} role="dialog" aria-modal="true" onClick={() => { setLightboxUrl(null) }}>
          <img className={css.lightboxImg} src={lightboxUrl} alt={t('resultPreview')} onClick={(event) => { event.stopPropagation() }} />
        </div>
      )}
    </div>
  )
}
