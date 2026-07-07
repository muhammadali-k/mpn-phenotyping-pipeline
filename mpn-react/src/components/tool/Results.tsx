import { useState } from 'react'
import { Check, ChevronRight, Minus, TriangleAlert, X } from 'lucide-react'
import {
  FIELD_BY_KEY, GROUP_LABEL, GROUP_ORDER, type ClassifyResult, type Criterion,
  type PrognosisTool, type SourceTag,
} from '@/lib/engine'
import {
  CategoricalChip, SourceChip, SourceProvider, SourceRail, type SourceItem, type Status,
} from '@/components/ui/primitives'
import { cx, fmtValue } from '@/lib/util'

const TIER_STATUS: Record<string, Status> = {
  vlow: 'success', low: 'success', int1: 'warn', int: 'warn', int2: 'warn', high: 'danger', vhigh: 'danger',
}
const SRC_STYLE: Record<SourceTag, string> = {
  structured: 'text-info border-info/30 bg-info/8',
  pathology: 'text-accent border-accent/30 bg-accent-soft',
  note: 'text-muted border-line bg-surface2',
}

export function Results({ result }: { result: ClassifyResult }) {
  const { diagnosis: dx, prognosis: prog, merged } = result

  // deterministic citation list: [1] WHO, then one per prognosis tool
  const sources: SourceItem[] = [{ n: 1, label: 'WHO ' + dx.whoEdition.replace('WHO ', ''), citation: 'WHO Classification of Haematolymphoid Tumours (2016 / 2022)' }]
  const toolChipN: Record<string, number> = {}
  prog.order.forEach((k) => {
    const t = prog.tools[k]
    const n = sources.length + 1
    toolChipN[k] = n
    sources.push({ n, label: t.name, citation: t.citation })
  })

  const metCount = (dx.criteria || []).filter((c) => c.status === 'met').length

  return (
    <SourceProvider>
      {/* diagnosis hero */}
      <div className="corners relative rounded-[10px] border border-line-strong bg-surface p-6 sm:p-8">
        <span className="cm tl" aria-hidden /><span className="cm tr" aria-hidden />
        <span className="cm bl" aria-hidden /><span className="cm br" aria-hidden />
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {dx.whoEdition} · classification
            </div>
            {dx.code && dx.code !== 'NONE' && (
              <div className="mt-2 font-mono text-[12px] text-muted">{dx.code}</div>
            )}
            <h3 className="mt-1 font-display text-[32px] leading-[1.08] tracking-[-0.015em] sm:text-[38px]">
              {dx.label}
              <SourceChip n={1} label={sources[0].label} />
            </h3>
          </div>
          <div className="text-right">
            <div className="font-display text-[34px] leading-none tnum">{dx.confidence}%</div>
            <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.1em] text-faint">criteria known</div>
          </div>
        </div>
        <p className="mt-4 max-w-[62ch] text-[14.5px] text-muted">{dx.summary}</p>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        {/* criteria */}
        <div className="rounded-[10px] border border-line bg-surface">
          <div className="flex items-center gap-3 border-b border-line px-5 py-4">
            <h4 className="text-[15px] font-semibold">WHO diagnostic criteria</h4>
            <div className="flex-1" />
            <span className="font-mono text-[11px] text-faint tnum">{metCount} met</span>
          </div>
          <ul className="px-5">
            {(dx.criteria || []).map((c, i) => <CriterionRow key={i} c={c} />)}
          </ul>
          {dx.missing.length > 0 && (
            <div className="m-4 flex gap-2.5 rounded-[8px] bg-[color-mix(in_srgb,var(--c-warn)_10%,transparent)] px-3.5 py-3 text-[12.5px] text-warn">
              <TriangleAlert size={16} className="mt-0.5 shrink-0" />
              <span>Missing inputs that would sharpen this call: <strong>{dx.missing.map((k) => FIELD_BY_KEY[k]?.label || k).join(', ')}</strong>.</span>
            </div>
          )}
        </div>

        {/* prognosis */}
        <div>
          <div className="mb-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Risk stratification</div>
            <div className="mt-1 text-[12.5px] text-faint">
              {dx.code === 'PV' ? 'Conventional PV thrombotic risk'
                : dx.code === 'ET' ? 'Revised IPSET (thrombosis + survival)'
                : dx.code === 'MF' ? 'DIPSS family + mutation-enhanced models'
                : 'No prognostic model applies to this classification'}
            </div>
          </div>
          {prog.order.length > 0 ? (
            <div className="space-y-3.5">
              {prog.order.map((k) => (
                <RiskCard key={k} tool={prog.tools[k]} primary={k === prog.primaryKey} chipN={toolChipN[k]} />
              ))}
              {prog.missing.length > 0 && (
                <div className="flex gap-2.5 rounded-[8px] bg-[color-mix(in_srgb,var(--c-info)_9%,transparent)] px-3.5 py-3 text-[12.5px] text-info">
                  <TriangleAlert size={16} className="mt-0.5 shrink-0" />
                  <span>Add <strong>{prog.missing.map((k) => FIELD_BY_KEY[k]?.label || k).join(', ')}</strong> to enable the fuller molecular / cytogenetic models.</span>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-[10px] border border-line bg-surface px-5 py-6 text-[13px] text-muted">
              Prognostic scoring is defined for confirmed PV, ET, or MF. Complete the diagnostic criteria to unlock risk models.
            </div>
          )}
        </div>
      </div>

      {/* resolved variables */}
      <div className="mt-5 rounded-[10px] border border-line bg-surface">
        <div className="flex items-center gap-3 border-b border-line px-5 py-4">
          <h4 className="text-[15px] font-semibold">Resolved variables</h4>
          <div className="flex-1" />
          <span className="font-mono text-[10.5px] text-faint">source priority: structured › pathology › note</span>
        </div>
        <div className="px-5 py-4">
          {Object.keys(merged.variables).length === 0 ? (
            <p className="text-[13px] text-muted">No variables provided.</p>
          ) : (
            GROUP_ORDER.map((group) => {
              const keys = Object.keys(merged.variables).filter((k) => FIELD_BY_KEY[k]?.group === group)
              if (!keys.length) return null
              return (
                <div key={group} className="mb-4 last:mb-0">
                  <div className="mb-2 font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint">{GROUP_LABEL[group]}</div>
                  <table className="w-full text-[13px]">
                    <tbody>
                      {keys.map((k) => {
                        const f = FIELD_BY_KEY[k]
                        const src = merged.sources[k] || 'note'
                        return (
                          <tr key={k} className="border-b border-line last:border-0">
                            <td className="py-2 pr-3 text-muted">{f.label}{f.unit ? ` (${f.unit})` : ''}</td>
                            <td className="py-2 pr-3 font-mono tnum">{fmtValue(merged.variables[k])}</td>
                            <td className="py-2 text-right">
                              <span className={cx('rounded-[5px] border px-1.5 py-[1px] font-mono text-[9.5px] uppercase tracking-[0.06em]', SRC_STYLE[src])}>{src}</span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )
            })
          )}
          <SourceRail sources={sources} />
        </div>
      </div>

      <div className="mt-5 flex gap-2.5 rounded-[8px] bg-[color-mix(in_srgb,var(--c-warn)_10%,transparent)] px-4 py-3.5 text-[12.5px] text-warn">
        <TriangleAlert size={17} className="mt-0.5 shrink-0" />
        <span><strong>Investigational output.</strong> An automated re-implementation of published criteria for research and decision support — not a diagnosis. A qualified hematologist must confirm all findings.</span>
      </div>
    </SourceProvider>
  )
}

function CriterionRow({ c }: { c: Criterion }) {
  const icon = c.status === 'met' ? <Check size={13} /> : c.status === 'not' ? <X size={13} /> : <Minus size={13} />
  const statusWord = c.status === 'met' ? 'Met' : c.status === 'not' ? 'Not met' : 'Unknown'
  const tone = c.status === 'met' ? 'bg-[color-mix(in_srgb,var(--c-success)_16%,transparent)] text-success'
    : c.status === 'not' ? 'bg-[color-mix(in_srgb,var(--c-danger)_14%,transparent)] text-danger'
    : 'bg-surface2 text-muted'
  return (
    <li className="flex gap-3 border-b border-line py-3 last:border-0">
      <span role="img" aria-label={statusWord} className={cx('mt-0.5 grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full', tone)}>{icon}</span>
      <div className="min-w-0">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-faint">{c.set} · {c.tier}</div>
        <div className="text-[13.5px] leading-snug">{c.label}</div>
        {c.detail && <div className="mt-0.5 font-mono text-[11.5px] text-muted tnum">{c.detail}</div>}
      </div>
    </li>
  )
}

function RiskCard({ tool, primary, chipN }: { tool: PrognosisTool; primary: boolean; chipN: number }) {
  const [open, setOpen] = useState(primary)
  const status = TIER_STATUS[tool.tier] || 'neutral'
  return (
    <div className={cx('rounded-[10px] border bg-surface', primary ? 'border-accent' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-3">
        <span className="text-[14.5px] font-semibold">{tool.name}</span>
        <SourceChip n={chipN} label={tool.name} />
        {primary && <span className="rounded-[5px] border border-accent px-1.5 py-[1px] font-mono text-[9.5px] uppercase tracking-[0.08em] text-accent">Primary</span>}
        <div className="flex-1" />
        <CategoricalChip status={status}>
          {tool.category}{tool.total != null ? ` · ${tool.total} pts` : ''}
        </CategoricalChip>
      </div>
      <div className="px-4 py-3">
        <p className="text-[13px] text-muted">{tool.note}</p>
        <button
          type="button" onClick={() => setOpen((o) => !o)}
          className="mt-2 inline-flex items-center gap-1 font-mono text-[12px] text-accent"
          aria-expanded={open}
        >
          <ChevronRight size={13} className={cx('transition-transform', open && 'rotate-90')} />
          Scoring &amp; reference
        </button>
        {open && (
          <div className="mt-3">
            <table className="w-full text-[12.5px]">
              <tbody>
                {tool.points.map((p, i) => (
                  <tr key={i} className="border-b border-line last:border-0">
                    <td className="py-1.5 pr-3">
                      {p.label}
                      {p.note && <div className="font-mono text-[11px] text-faint tnum">{p.note}</div>}
                    </td>
                    <td className="py-1.5 text-right font-mono font-medium text-muted tnum whitespace-nowrap">
                      {typeof p.pts === 'number' ? `+${p.pts}` : p.pts}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-2.5 text-[11.5px] text-faint">
              <span className="text-muted">Basis:</span> {tool.evidence}<br />
              <span className="text-muted">Reference:</span> {tool.citation}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
