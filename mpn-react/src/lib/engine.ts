/*
 * MPN Phenotyping Engine (TypeScript port)
 * ----------------------------------------
 * Faithful re-implementation of the diagnosis + prognosis logic from
 * muhammadali-k/mpn-phenotyping-pipeline. Ported from the reviewed
 * vanilla-JS engine, preserving every clinical fix:
 *   - PV marrow-waiver gated behind markedly-elevated counts (WHO)
 *   - Conventional PV risk = indeterminate when age is unknown
 *   - OpenAI omits temperature for o-series models
 *   - Gemini responseSchema omits the empty `sources` object
 *
 * 5 stages: extraction -> normalize -> merge (structured > pathology > note)
 *           -> WHO 2016/2022 diagnosis -> prognosis.
 * Not a medical device. Investigational prototype only.
 */

// ---------------------------------------------------------------- types
export type FieldType = 'number' | 'enum' | 'bool' | 'list' | 'text'
export type FieldGroup = 'demographics' | 'labs' | 'molecular' | 'pathology'
export type FieldSource = 'struct' | 'llm' | 'either'

export interface Field {
  group: FieldGroup
  key: string
  label: string
  type: FieldType
  options: string[] | null
  source: FieldSource
  unit: string
}

export type VarValue = string | number | boolean | string[]
export type Variables = Record<string, VarValue>
export type SourceTag = 'structured' | 'pathology' | 'note'

export interface Extraction {
  variables: Variables
  sources: Record<string, SourceTag>
  rationale: string
  impression: string
}

export type CriterionStatus = 'met' | 'not' | 'unknown'
export interface Criterion {
  set: 'PV' | 'ET' | 'PMF'
  tier: 'major' | 'minor'
  label: string
  status: CriterionStatus
  detail: string
}

export type DxCode = 'PV' | 'ET' | 'MF' | 'MPN-U' | 'NONE'
export interface Diagnosis {
  code: DxCode
  label: string
  whoEdition: string
  confidence: number
  summary: string
  criteria: Criterion[]
  minorsMet: number
  missing: string[]
  overt: boolean
}

export type RiskTier = 'vlow' | 'low' | 'int1' | 'int' | 'int2' | 'high' | 'vhigh'
export interface ScorePoint { label: string; pts: number | string; note: string }
export interface PrognosisTool {
  key: string
  name: string
  applicable: boolean
  category: string
  tier: RiskTier
  total: number | null
  points: ScorePoint[]
  note: string
  evidence: string
  citation: string
}
export interface Prognosis {
  primaryKey: string | null
  order: string[]
  tools: Record<string, PrognosisTool>
  missing: string[]
}

export type ProviderKey = 'openai' | 'anthropic' | 'gemini'
export interface Provider {
  key: ProviderKey
  label: string
  accent: string
  keyPlaceholder: string
  keyHelp: string
  keyPattern: RegExp
  models: string[]
  defaultModel: string
}

export interface LLMConfig { provider: ProviderKey; key: string; model: string }
export interface LLMResult { raw: unknown; provider: ProviderKey; model: string }

// ---------------------------------------------------------------- schema
const FIELDS_RAW: Array<[FieldGroup, string, string, FieldType, string[] | null, FieldSource, string]> = [
  ['demographics', 'age', 'Age', 'number', null, 'struct', 'yr'],
  ['demographics', 'sex', 'Sex', 'enum', ['male', 'female'], 'struct', ''],
  ['demographics', 'constitutional_symptoms', 'Constitutional symptoms', 'bool', null, 'either', ''],
  ['demographics', 'splenomegaly', 'Palpable splenomegaly', 'bool', null, 'either', ''],
  ['demographics', 'spleen_cm', 'Spleen (cm below costal margin)', 'number', null, 'either', 'cm'],
  ['demographics', 'prior_thrombosis', 'Prior thrombosis', 'bool', null, 'either', ''],
  ['demographics', 'thrombosis_type', 'Thrombosis type', 'enum', ['arterial', 'venous', 'both'], 'either', ''],
  ['demographics', 'cv_risk_factors', 'Cardiovascular risk factors', 'bool', null, 'either', ''],
  ['demographics', 'transfusion_dependent', 'Transfusion dependent', 'bool', null, 'either', ''],

  ['labs', 'hemoglobin', 'Hemoglobin', 'number', null, 'struct', 'g/dL'],
  ['labs', 'hematocrit', 'Hematocrit', 'number', null, 'struct', '%'],
  ['labs', 'wbc', 'WBC', 'number', null, 'struct', '×10⁹/L'],
  ['labs', 'platelets', 'Platelets', 'number', null, 'struct', '×10⁹/L'],
  ['labs', 'ldh', 'LDH', 'number', null, 'struct', 'U/L'],
  ['labs', 'ldh_uln', 'LDH upper limit of normal', 'number', null, 'struct', 'U/L'],
  ['labs', 'peripheral_blasts', 'Peripheral-blood blasts', 'number', null, 'either', '%'],
  ['labs', 'epo', 'Serum erythropoietin', 'enum', ['low', 'normal', 'high'], 'either', ''],

  ['molecular', 'jak2_v617f', 'JAK2 V617F', 'enum', ['positive', 'negative'], 'struct', ''],
  ['molecular', 'jak2_exon12', 'JAK2 exon 12', 'enum', ['positive', 'negative'], 'struct', ''],
  ['molecular', 'calr', 'CALR', 'enum', ['type1', 'type2', 'other', 'negative'], 'struct', ''],
  ['molecular', 'mpl', 'MPL', 'enum', ['positive', 'negative'], 'struct', ''],
  ['molecular', 'triple_negative', 'Triple negative', 'bool', null, 'struct', ''],
  ['molecular', 'hmr_mutations', 'High-molecular-risk mutations', 'list', ['ASXL1', 'EZH2', 'SRSF2', 'IDH1', 'IDH2', 'U2AF1Q157'], 'struct', ''],
  ['molecular', 'karyotype_risk', 'Karyotype risk', 'enum', ['favorable', 'unfavorable', 'very_high'], 'struct', ''],
  ['molecular', 'karyotype_detail', 'Karyotype detail', 'text', null, 'either', ''],

  ['pathology', 'bm_cellularity', 'Marrow cellularity', 'enum', ['hypercellular', 'normocellular', 'hypocellular'], 'llm', ''],
  ['pathology', 'megakaryocyte_pattern', 'Megakaryocyte morphology', 'enum', ['large_mature', 'pleomorphic', 'atypical_clustered', 'normal'], 'llm', ''],
  ['pathology', 'reticulin_fibrosis_grade', 'Reticulin/collagen fibrosis (MF grade)', 'enum', ['0', '1', '2', '3'], 'llm', ''],
  ['pathology', 'panmyelosis', 'Trilineage panmyelosis', 'bool', null, 'llm', ''],
  ['pathology', 'granulocytic_proliferation', 'Granulocytic proliferation', 'bool', null, 'llm', ''],
  ['pathology', 'decreased_erythropoiesis', 'Decreased erythropoiesis', 'bool', null, 'llm', ''],
  ['pathology', 'leukoerythroblastosis', 'Leukoerythroblastic blood film', 'bool', null, 'llm', ''],
  ['pathology', 'red_cell_mass', 'Red cell mass', 'enum', ['increased', 'normal'], 'either', ''],
]

export const FIELDS: Field[] = FIELDS_RAW.map((f) => ({
  group: f[0], key: f[1], label: f[2], type: f[3], options: f[4], source: f[5], unit: f[6],
}))

export const FIELD_BY_KEY: Record<string, Field> = {}
FIELDS.forEach((f) => { FIELD_BY_KEY[f.key] = f })

export const GROUP_LABEL: Record<FieldGroup, string> = {
  demographics: 'Demographics & clinical',
  labs: 'Structured labs',
  molecular: 'Molecular & cytogenetics',
  pathology: 'Bone-marrow pathology',
}
export const GROUP_ORDER: FieldGroup[] = ['demographics', 'labs', 'molecular', 'pathology']

export const PROVIDERS: Record<ProviderKey, Provider> = {
  openai: {
    key: 'openai', label: 'OpenAI', accent: '#10a37f',
    keyPlaceholder: 'sk-...', keyHelp: 'Create a key at platform.openai.com/api-keys',
    keyPattern: /^sk-/, models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o4-mini'], defaultModel: 'gpt-4o',
  },
  anthropic: {
    key: 'anthropic', label: 'Anthropic (Claude)', accent: '#C15F3C',
    keyPlaceholder: 'sk-ant-...', keyHelp: 'Create a key at console.anthropic.com/settings/keys',
    keyPattern: /^sk-ant-/, models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'], defaultModel: 'claude-sonnet-4-5',
  },
  gemini: {
    key: 'gemini', label: 'Google (Gemini)', accent: '#1a73e8',
    keyPlaceholder: 'AIza...', keyHelp: 'Create a key at aistudio.google.com/app/apikey',
    keyPattern: /^AIza/, models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'], defaultModel: 'gemini-2.5-flash',
  },
}
export const PROVIDER_ORDER: ProviderKey[] = ['openai', 'anthropic', 'gemini']

// ---------------------------------------------------------------- helpers
function num(x: unknown): number | null {
  if (x === null || x === undefined || x === '') return null
  const n = typeof x === 'number' ? x : parseFloat(String(x).replace(/[^0-9.\-]/g, ''))
  return isNaN(n) ? null : n
}
function truthy(x: unknown): boolean {
  if (x === true) return true
  if (x === false || x === null || x === undefined) return false
  const s = String(x).toLowerCase().trim()
  return s === 'true' || s === 'yes' || s === 'y' || s === 'present' || s === 'positive' || s === '1'
}
function isPos(x: unknown): boolean { return x === 'positive' || x === true }

// ---------------------------------------------------------------- stage 2
export function normalizeExtraction(raw: unknown): Extraction {
  const out: Extraction = { variables: {}, sources: {}, rationale: '', impression: '' }
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, unknown>
  const vars = (r.variables && typeof r.variables === 'object' ? r.variables : r) as Record<string, unknown>
  const srcs = (r.sources && typeof r.sources === 'object' ? r.sources : {}) as Record<string, unknown>
  out.rationale = typeof r.rationale === 'string' ? r.rationale : ''
  out.impression = typeof r.impression === 'string' ? r.impression : ''

  Object.keys(FIELD_BY_KEY).forEach((key) => {
    if (!(key in vars)) return
    const f = FIELD_BY_KEY[key]
    let v: unknown = vars[key]
    if (v === null || v === undefined || v === '' || v === 'unknown' || v === 'not reported') return
    if (f.type === 'number') v = num(v)
    else if (f.type === 'bool') v = truthy(v)
    else if (f.type === 'list') {
      let arr = Array.isArray(v) ? (v as string[]) : String(v).split(/[,;]+/).map((s) => s.trim())
      arr = arr.filter(Boolean)
      v = arr
    } else if (f.type === 'enum') {
      v = String(v).toLowerCase().replace(/\s+/g, '_')
      if (key === 'reticulin_fibrosis_grade') v = (v as string).replace(/[^0-9]/g, '')
    } else v = String(v)
    if (v === null || v === '' || (Array.isArray(v) && !v.length)) return
    out.variables[key] = v as VarValue
    const s = srcs[key]
    // Trust the model's per-field source; otherwise default by group — marrow /
    // pathology findings default to 'pathology', everything else to 'note'.
    if (s) out.sources[key] = s === 'pathology' ? 'pathology' : 'note'
    else out.sources[key] = f.group === 'pathology' ? 'pathology' : 'note'
  })
  return out
}

// ---------------------------------------------------------------- stage 4
export function mergeSources(structured: Variables, extracted: Extraction): { variables: Variables; sources: Record<string, SourceTag> } {
  const variables: Variables = {}
  const sources: Record<string, SourceTag> = {}
  Object.keys(extracted.variables || {}).forEach((k) => {
    variables[k] = extracted.variables[k]
    sources[k] = (extracted.sources && extracted.sources[k]) || 'note'
  })
  Object.keys(structured || {}).forEach((k) => {
    if (!FIELD_BY_KEY[k]) return
    let v: VarValue | null = structured[k]
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return
    const f = FIELD_BY_KEY[k]
    if (f.type === 'number') v = num(v)
    else if (f.type === 'bool') v = !!v
    if (v === null) return
    variables[k] = v
    sources[k] = 'structured'
  })
  return { variables, sources }
}

// ---------------------------------------------------------------- stage 5a
function tri(known: boolean, cond: boolean): CriterionStatus { return !known ? 'unknown' : (cond ? 'met' : 'not') }

function driverLabel(v: Variables): string {
  const parts: string[] = []
  if (isPos(v.jak2_v617f)) parts.push('JAK2 V617F+')
  if (isPos(v.jak2_exon12)) parts.push('JAK2 exon12+')
  if (v.calr && v.calr !== 'negative') parts.push('CALR ' + v.calr)
  if (isPos(v.mpl)) parts.push('MPL+')
  if (truthy(v.triple_negative)) parts.push('triple-negative')
  return parts.join(', ')
}

export function diagnose(v: Variables): Diagnosis {
  const missing: string[] = []
  const need = (keys: string[]) => keys.forEach((k) => {
    if (v[k] === undefined || v[k] === null || v[k] === '') { if (missing.indexOf(k) < 0) missing.push(k) }
  })

  const sex = v.sex
  const hb = num(v.hemoglobin)
  const hct = num(v.hematocrit)
  const plt = num(v.platelets)
  const wbc = num(v.wbc)
  const ldh = num(v.ldh)
  const uln = num(v.ldh_uln) || 250
  const fib = v.reticulin_fibrosis_grade !== undefined && v.reticulin_fibrosis_grade !== null && v.reticulin_fibrosis_grade !== ''
    ? parseInt(String(v.reticulin_fibrosis_grade), 10) : null

  const jak2 = isPos(v.jak2_v617f) || isPos(v.jak2_exon12)
  const anyDriver = jak2 || (!!v.calr && v.calr !== 'negative') || isPos(v.mpl)

  // ---- PV ----
  const pvHbKnown = hb !== null || hct !== null || !!v.red_cell_mass
  const pvHb = (sex === 'male' && ((hb !== null && hb > 16.5) || (hct !== null && hct > 49))) ||
    (sex === 'female' && ((hb !== null && hb > 16.0) || (hct !== null && hct > 48))) ||
    (!sex && ((hb !== null && hb > 16.5) || (hct !== null && hct > 49))) ||
    v.red_cell_mass === 'increased'
  // Marrow biopsy (major 2) may be waived only with markedly elevated counts.
  const pvHbHigh = (sex === 'male' && ((hb !== null && hb > 18.5) || (hct !== null && hct > 55.5))) ||
    (sex === 'female' && ((hb !== null && hb > 16.5) || (hct !== null && hct > 49.5))) ||
    (!sex && ((hb !== null && hb > 18.5) || (hct !== null && hct > 55.5)))
  const pvBMKnown = v.megakaryocyte_pattern !== undefined || v.panmyelosis !== undefined || v.bm_cellularity !== undefined
  const pvBM = truthy(v.panmyelosis) || (v.bm_cellularity === 'hypercellular' && v.megakaryocyte_pattern === 'pleomorphic')
  const pvMut = jak2
  const pvEpoKnown = v.epo !== undefined && v.epo !== null && v.epo !== ''
  const pvEpo = v.epo === 'low'

  const pvCriteria: Criterion[] = [
    { set: 'PV', tier: 'major', label: 'Hb >16.5 (M) / >16.0 (F) g/dL, Hct >49% (M) / >48% (F), or ↑ red cell mass', status: tri(pvHbKnown, pvHb), detail: hb !== null ? ('Hb ' + hb + ' g/dL' + (hct !== null ? ', Hct ' + hct + '%' : '')) : (hct !== null ? 'Hct ' + hct + '%' : (v.red_cell_mass ? 'RCM ' + v.red_cell_mass : '')) },
    { set: 'PV', tier: 'major', label: 'BM trilineage panmyelosis with pleomorphic megakaryocytes', status: tri(pvBMKnown, pvBM), detail: v.megakaryocyte_pattern ? String(v.megakaryocyte_pattern).replace(/_/g, ' ') + (v.bm_cellularity ? ', ' + v.bm_cellularity : '') : '' },
    { set: 'PV', tier: 'major', label: 'JAK2 V617F or JAK2 exon 12 mutation', status: tri(v.jak2_v617f !== undefined || v.jak2_exon12 !== undefined, pvMut), detail: isPos(v.jak2_v617f) ? 'JAK2 V617F+' : (isPos(v.jak2_exon12) ? 'JAK2 exon 12+' : '') },
    { set: 'PV', tier: 'minor', label: 'Subnormal serum erythropoietin', status: tri(pvEpoKnown, pvEpo), detail: v.epo ? 'EPO ' + v.epo : '' },
  ]
  const pvDx = (pvHb && pvBM && pvMut) || (pvHbHigh && pvMut && pvEpo)

  // ---- ET ----
  const etPlt = plt !== null && plt >= 450
  const etBMKnown = v.megakaryocyte_pattern !== undefined || fib !== null
  const etBM = (v.megakaryocyte_pattern === 'large_mature' || v.megakaryocyte_pattern === 'normal') && (fib === null || fib <= 1)
  const etExclude = !pvDx && (fib === null || fib < 2)
  const etMut = anyDriver
  const etMinor = anyDriver || (plt !== null)
  const etCriteria: Criterion[] = [
    { set: 'ET', tier: 'major', label: 'Platelets ≥450 ×10⁹/L', status: tri(plt !== null, etPlt), detail: plt !== null ? plt + ' ×10⁹/L' : '' },
    { set: 'ET', tier: 'major', label: 'BM: proliferation of enlarged mature megakaryocytes; no relevant fibrosis', status: tri(etBMKnown, etBM), detail: (v.megakaryocyte_pattern ? String(v.megakaryocyte_pattern).replace(/_/g, ' ') : '') + (fib !== null ? ', MF-' + fib : '') },
    { set: 'ET', tier: 'major', label: 'Does not meet WHO criteria for PV, PMF, CML, MDS', status: tri(true, etExclude), detail: pvDx ? 'meets PV' : (fib !== null && fib >= 2 ? 'fibrosis ≥grade 2' : 'criteria not met') },
    { set: 'ET', tier: 'major', label: 'JAK2, CALR, or MPL mutation', status: tri(v.jak2_v617f !== undefined || v.calr !== undefined || v.mpl !== undefined, etMut), detail: driverLabel(v) },
    { set: 'ET', tier: 'minor', label: 'Presence of a clonal marker or no evidence of reactive thrombocytosis', status: tri(anyDriver || plt !== null, etMinor), detail: anyDriver ? 'clonal driver present' : '' },
  ]
  const etDx = (etPlt && etBM && etExclude && etMut) || (etPlt && etBM && etExclude && etMinor)

  // ---- PMF ----
  const pmfFibKnown = fib !== null || v.megakaryocyte_pattern !== undefined
  const overt = fib !== null && fib >= 2
  const prefibrotic = (fib === null || fib < 2) && v.megakaryocyte_pattern === 'atypical_clustered' &&
    (v.bm_cellularity === 'hypercellular' || truthy(v.granulocytic_proliferation))
  const pmfMega = (v.megakaryocyte_pattern === 'atypical_clustered') && (overt || prefibrotic || truthy(v.decreased_erythropoiesis) || truthy(v.granulocytic_proliferation))
  const pmfExclude = !pvDx && !etDx
  const pmfMut = anyDriver
  const mAnemia = (sex === 'male' && hb !== null && hb < 13) || (sex === 'female' && hb !== null && hb < 12) || (!sex && hb !== null && hb < 12)
  const mLeuko = wbc !== null && wbc >= 11
  const mSpleen = truthy(v.splenomegaly)
  const mLDH = ldh !== null && ldh > uln
  const mLEB = truthy(v.leukoerythroblastosis)
  const minorsMet = [mAnemia, mLeuko, mSpleen, mLDH, mLEB].filter(Boolean).length
  const pmfCriteria: Criterion[] = [
    { set: 'PMF', tier: 'major', label: 'Megakaryocytic proliferation & atypia with reticulin/collagen fibrosis (overt ≥grade 2, or prefibrotic <grade 2 with ↑ cellularity + granulocytic proliferation)', status: tri(pmfFibKnown, pmfMega), detail: (v.megakaryocyte_pattern ? String(v.megakaryocyte_pattern).replace(/_/g, ' ') : '') + (fib !== null ? ', MF-' + fib : '') + (overt ? ' (overt)' : (prefibrotic ? ' (prefibrotic)' : '')) },
    { set: 'PMF', tier: 'major', label: 'Does not meet WHO criteria for ET, PV, CML, MDS', status: tri(true, pmfExclude), detail: pvDx ? 'meets PV' : (etDx ? 'meets ET' : 'criteria not met') },
    { set: 'PMF', tier: 'major', label: 'JAK2, CALR, or MPL mutation (or another clonal marker / no reactive fibrosis)', status: tri(v.jak2_v617f !== undefined || v.calr !== undefined || v.mpl !== undefined, pmfMut), detail: driverLabel(v) },
    { set: 'PMF', tier: 'minor', label: 'Anemia not attributed to a comorbid condition', status: tri(hb !== null, mAnemia), detail: hb !== null ? 'Hb ' + hb : '' },
    { set: 'PMF', tier: 'minor', label: 'Leukocytosis ≥11 ×10⁹/L', status: tri(wbc !== null, mLeuko), detail: wbc !== null ? wbc + ' ×10⁹/L' : '' },
    { set: 'PMF', tier: 'minor', label: 'Palpable splenomegaly', status: tri(v.splenomegaly !== undefined, mSpleen), detail: v.spleen_cm ? v.spleen_cm + ' cm' : (mSpleen ? 'present' : '') },
    { set: 'PMF', tier: 'minor', label: 'LDH above reference range', status: tri(ldh !== null, mLDH), detail: ldh !== null ? ldh + ' U/L (ULN ' + uln + ')' : '' },
    { set: 'PMF', tier: 'minor', label: 'Leukoerythroblastosis', status: tri(v.leukoerythroblastosis !== undefined, mLEB), detail: mLEB ? 'present' : '' },
  ]
  const pmfDx = pmfMega && pmfExclude && pmfMut && minorsMet >= 1

  // ---- choose ----
  let code: DxCode = 'NONE'
  let label = ''
  let summary = ''
  let criteria: Criterion[] = []
  if (pvDx) { code = 'PV'; label = 'Polycythemia Vera'; criteria = pvCriteria }
  else if (pmfDx) { code = 'MF'; label = overt ? 'Primary Myelofibrosis (overt fibrotic)' : 'Primary Myelofibrosis (prefibrotic / early)'; criteria = pmfCriteria }
  else if (etDx) { code = 'ET'; label = 'Essential Thrombocythemia'; criteria = etCriteria }
  else {
    const scores = [
      { code: 'PV', n: pvCriteria.filter((c) => c.status === 'met').length, crit: pvCriteria, label: 'Polycythemia Vera' },
      { code: 'ET', n: etCriteria.filter((c) => c.status === 'met').length, crit: etCriteria, label: 'Essential Thrombocythemia' },
      { code: 'MF', n: pmfCriteria.filter((c) => c.status === 'met').length, crit: pmfCriteria, label: 'Primary Myelofibrosis' },
    ].sort((a, b) => b.n - a.n)
    if (anyDriver || plt !== null || hb !== null) {
      code = 'MPN-U'; label = 'MPN, unclassifiable / criteria not fully met'; criteria = scores[0].crit
      summary = 'No disease meets all WHO major criteria with the data provided; closest profile resembles ' + scores[0].label + '. Review flagged missing variables.'
    } else {
      code = 'NONE'; label = 'Insufficient data for classification'; criteria = scores[0].crit
      summary = 'Not enough information to apply WHO criteria.'
    }
  }

  const decisive = criteria.filter((c) => c.tier === 'major')
  const known = decisive.filter((c) => c.status !== 'unknown').length
  const confidence = decisive.length ? Math.round((known / decisive.length) * 100) : 0

  if (!summary) {
    if (code === 'PV') summary = 'Meets WHO criteria for polycythemia vera: erythrocytosis with a JAK2 mutation' + (pvEpo ? ' and subnormal EPO' : '') + '.'
    else if (code === 'ET') summary = 'Meets WHO criteria for essential thrombocythemia: sustained thrombocytosis with characteristic megakaryocyte morphology and a clonal driver.'
    else if (code === 'MF') summary = 'Meets WHO criteria for primary myelofibrosis: atypical megakaryocytic proliferation with fibrosis and ≥' + minorsMet + ' minor criteria.'
  }

  if (code === 'PV') need(['hemoglobin', 'jak2_v617f', 'epo', 'megakaryocyte_pattern'])
  else if (code === 'ET') need(['platelets', 'jak2_v617f', 'megakaryocyte_pattern', 'reticulin_fibrosis_grade'])
  else need(['hemoglobin', 'wbc', 'platelets', 'reticulin_fibrosis_grade', 'peripheral_blasts', 'megakaryocyte_pattern'])

  return { code, label, whoEdition: 'WHO 2016 / 2022', confidence, summary, criteria, minorsMet, missing, overt }
}

// ---------------------------------------------------------------- stage 5b
export function prognose(dx: Diagnosis, v: Variables): Prognosis {
  const out: Prognosis = { primaryKey: null, order: [], tools: {}, missing: [] }
  const age = num(v.age)
  const hb = num(v.hemoglobin)
  const wbc = num(v.wbc)
  const plt = num(v.platelets)
  const blasts = num(v.peripheral_blasts)
  const sex = v.sex
  const symptoms = truthy(v.constitutional_symptoms)
  const thrombo = truthy(v.prior_thrombosis)
  const jak2 = isPos(v.jak2_v617f)
  const hmr = Array.isArray(v.hmr_mutations) ? (v.hmr_mutations as string[]) : []
  const karyo = v.karyotype_risk
  const transfusion = truthy(v.transfusion_dependent)
  const fib = v.reticulin_fibrosis_grade !== undefined && v.reticulin_fibrosis_grade !== null && v.reticulin_fibrosis_grade !== ''
    ? parseInt(String(v.reticulin_fibrosis_grade), 10) : null
  const calrType1 = v.calr === 'type1'

  const pt = (label: string, pts: number | string, note?: string): ScorePoint => ({ label, pts, note: note || '' })

  // ---- PV ----
  if (dx.code === 'PV') {
    const pvHigh = (age !== null && age >= 60) || thrombo
    const pvIndeterminate = age === null && !thrombo
    out.tools.pv_conv = {
      key: 'pv_conv', name: 'Conventional PV risk', applicable: true,
      category: pvIndeterminate ? 'Risk indeterminate' : (pvHigh ? 'High risk' : 'Low risk'),
      tier: pvIndeterminate ? 'int' : (pvHigh ? 'high' : 'low'),
      total: null,
      points: [
        pt('Age ≥60 years', age !== null ? (age >= 60 ? 'yes' : 'no') : '?', age !== null ? age + ' yr' : 'unknown'),
        pt('History of thrombosis', thrombo ? 'yes' : 'no', String(v.thrombosis_type || '')),
      ],
      note: pvIndeterminate
        ? "Age is required to assign conventional PV thrombotic risk. Enter the patient's age to stratify (≥60 years or prior thrombosis = high risk)."
        : pvHigh
        ? 'High thrombotic risk — cytoreduction (e.g. hydroxyurea) plus low-dose aspirin and Hct <45% typically indicated.'
        : 'Low thrombotic risk — phlebotomy to Hct <45% and low-dose aspirin; cytoreduction generally reserved for intolerance or progression.',
      evidence: 'Risk defined by age and prior thrombosis; both stratify thrombotic risk in PV.',
      citation: 'Marchioli 2005; Barbui 2011 (ELN)',
    }
    out.primaryKey = 'pv_conv'; out.order = ['pv_conv']
    if (age === null) out.missing.push('age')
    return out
  }

  // ---- ET ----
  if (dx.code === 'ET') {
    const older = age !== null && age > 60
    let cat: string, tier: RiskTier
    if (thrombo || (older && jak2)) { cat = 'High risk'; tier = 'high' }
    else if (older && !jak2) { cat = 'Intermediate risk'; tier = 'int' }
    else if (!older && jak2) { cat = 'Low risk'; tier = 'low' }
    else { cat = 'Very low risk'; tier = 'vlow' }
    out.tools.ipset_t = {
      key: 'ipset_t', name: 'Revised IPSET-thrombosis', applicable: true, category: cat, tier, total: null,
      points: [
        pt('Prior thrombosis', thrombo ? 'yes' : 'no', ''),
        pt('Age >60 years', age !== null ? (older ? 'yes' : 'no') : '?', age !== null ? age + ' yr' : 'unknown'),
        pt('JAK2 V617F', jak2 ? 'positive' : 'negative', ''),
      ],
      note: tier === 'high' ? 'High thrombotic risk — cytoreduction plus antiplatelet therapy generally recommended.'
        : tier === 'int' ? 'Intermediate risk — antiplatelet therapy; cytoreduction individualized.'
        : tier === 'low' ? 'Low risk — low-dose aspirin usually sufficient.'
        : 'Very low risk — observation or aspirin depending on cardiovascular risk.',
      evidence: 'Four-tier revised IPSET-thrombosis by age, thrombosis history and JAK2 status.',
      citation: 'Barbui 2012; Haider 2016 (revised)',
    }
    out.order.push('ipset_t'); out.primaryKey = 'ipset_t'
    if (age !== null || wbc !== null) {
      let sPts = 0; const sRows: ScorePoint[] = []
      const a = age !== null && age >= 60 ? 2 : 0; sPts += a; sRows.push(pt('Age ≥60 years', a, age !== null ? age + ' yr' : 'unknown'))
      const w = wbc !== null && wbc >= 11 ? 1 : 0; sPts += w; sRows.push(pt('WBC ≥11 ×10⁹/L', w, wbc !== null ? String(wbc) : 'unknown'))
      const t = thrombo ? 1 : 0; sPts += t; sRows.push(pt('Prior thrombosis', t, ''))
      let sCat: string, sTier: RiskTier
      if (sPts === 0) { sCat = 'Low'; sTier = 'low' } else if (sPts <= 2) { sCat = 'Intermediate'; sTier = 'int' } else { sCat = 'High'; sTier = 'high' }
      out.tools.ipset_s = {
        key: 'ipset_s', name: 'IPSET (survival)', applicable: true, category: sCat + ' risk', tier: sTier, total: sPts, points: sRows,
        note: 'Survival model: low median survival not reached; intermediate ≈24.5 yr; high ≈13.8 yr.',
        evidence: 'Overall-survival companion to IPSET.', citation: 'Passamonti 2012 (IPSET)',
      }
      out.order.push('ipset_s')
    }
    if (age === null) out.missing.push('age')
    return out
  }

  // ---- MF ----
  if (dx.code === 'MF') {
    // DIPSS
    let dPts = 0; const dRows: ScorePoint[] = []
    { const a = age !== null && age > 65 ? 1 : 0; dPts += a; dRows.push(pt('Age >65 years', a, age !== null ? age + ' yr' : 'unknown')) }
    { const w = wbc !== null && wbc > 25 ? 1 : 0; dPts += w; dRows.push(pt('WBC >25 ×10⁹/L', w, wbc !== null ? String(wbc) : 'unknown')) }
    { const h = hb !== null && hb < 10 ? 2 : 0; dPts += h; dRows.push(pt('Hemoglobin <10 g/dL', h, hb !== null ? String(hb) : 'unknown')) }
    { const b = blasts !== null && blasts >= 1 ? 1 : 0; dPts += b; dRows.push(pt('Peripheral blasts ≥1%', b, blasts !== null ? blasts + '%' : 'unknown')) }
    { const c = symptoms ? 1 : 0; dPts += c; dRows.push(pt('Constitutional symptoms', c, '')) }
    let dTier: RiskTier, dCat: string, dBase: number
    if (dPts === 0) { dCat = 'Low'; dTier = 'low'; dBase = 0 }
    else if (dPts <= 2) { dCat = 'Intermediate-1'; dTier = 'int1'; dBase = 1 }
    else if (dPts <= 4) { dCat = 'Intermediate-2'; dTier = 'int2'; dBase = 2 }
    else { dCat = 'High'; dTier = 'high'; dBase = 3 }
    out.tools.dipss = {
      key: 'dipss', name: 'DIPSS', applicable: true, category: dCat + ' risk', tier: dTier, total: dPts, points: dRows,
      note: 'Median survival: low not reached; Int-1 ≈14.2 yr; Int-2 ≈4.0 yr; high ≈1.5 yr.',
      evidence: 'Dynamic IPSS — applicable at any time in the disease course.', citation: 'Passamonti 2010',
    }

    // DIPSS+
    let pPts = dBase; const pRows: ScorePoint[] = [pt('DIPSS category', dBase, dCat)]
    { const uk = (karyo === 'unfavorable' || karyo === 'very_high') ? 1 : 0; pPts += uk; pRows.push(pt('Unfavorable karyotype', karyo ? uk : '?', String(karyo || 'unknown'))) }
    { const lp = plt !== null && plt < 100 ? 1 : 0; pPts += lp; pRows.push(pt('Platelets <100 ×10⁹/L', plt !== null ? lp : '?', plt !== null ? String(plt) : 'unknown')) }
    { const tr = transfusion ? 1 : 0; pPts += tr; pRows.push(pt('Red-cell transfusion need', tr, '')) }
    let pTier: RiskTier, pCat: string
    if (pPts === 0) { pCat = 'Low'; pTier = 'low' }
    else if (pPts === 1) { pCat = 'Intermediate-1'; pTier = 'int1' }
    else if (pPts <= 3) { pCat = 'Intermediate-2'; pTier = 'int2' }
    else { pCat = 'High'; pTier = 'high' }
    out.tools.dipss_plus = {
      key: 'dipss_plus', name: 'DIPSS+', applicable: true, category: pCat + ' risk', tier: pTier, total: pPts, points: pRows,
      note: 'Adds karyotype, thrombocytopenia and transfusion need to DIPSS. Median survival high-risk ≈1.3 yr.',
      evidence: 'Refines DIPSS with cytogenetic and clinical variables.', citation: 'Gangat 2011',
    }

    // MIPSS70
    let mPts = 0; const mRows: ScorePoint[] = []
    { const h = hb !== null && hb < 10 ? 1 : 0; mPts += h; mRows.push(pt('Hemoglobin <10 g/dL', h, hb !== null ? String(hb) : 'unknown')) }
    { const w = wbc !== null && wbc > 25 ? 2 : 0; mPts += w; mRows.push(pt('WBC >25 ×10⁹/L', w, wbc !== null ? String(wbc) : 'unknown')) }
    { const p = plt !== null && plt < 100 ? 2 : 0; mPts += p; mRows.push(pt('Platelets <100 ×10⁹/L', p, plt !== null ? String(plt) : 'unknown')) }
    { const b = blasts !== null && blasts >= 2 ? 1 : 0; mPts += b; mRows.push(pt('Circulating blasts ≥2%', b, blasts !== null ? blasts + '%' : 'unknown')) }
    { const f = fib !== null && fib >= 2 ? 1 : 0; mPts += f; mRows.push(pt('BM fibrosis ≥grade 2', fib !== null ? f : '?', fib !== null ? 'MF-' + fib : 'unknown')) }
    { const c = symptoms ? 1 : 0; mPts += c; mRows.push(pt('Constitutional symptoms', c, '')) }
    { const noCalr = !calrType1 ? 1 : 0; mPts += noCalr; mRows.push(pt('Absence of CALR type-1/like', noCalr, calrType1 ? 'CALR type1 present' : '')) }
    { const h1 = hmr.length >= 1 ? 1 : 0; mPts += h1; mRows.push(pt('High-molecular-risk mutation', h1, hmr.join(', '))) }
    { const h2 = hmr.length >= 2 ? 2 : 0; mPts += h2; mRows.push(pt('≥2 HMR mutations', h2, hmr.length >= 2 ? hmr.length + ' HMR' : '')) }
    let mTier: RiskTier, mCat: string
    if (mPts <= 1) { mCat = 'Low'; mTier = 'low' }
    else if (mPts <= 4) { mCat = 'Intermediate'; mTier = 'int' }
    else { mCat = 'High'; mTier = 'high' }
    out.tools.mipss70 = {
      key: 'mipss70', name: 'MIPSS70', applicable: true, category: mCat + ' risk', tier: mTier, total: mPts, points: mRows,
      note: 'Mutation-enhanced IPSS for transplant-age patients (clinical + molecular, no karyotype).',
      evidence: '5-yr survival: low ≈95%, intermediate ≈70%, high ≈29%.', citation: 'Guglielmelli 2018',
    }

    // MIPSS70+ v2
    let vPts = 0; const vRows: ScorePoint[] = []
    {
      let sevPts: number, sev: string
      if (hb === null) { sevPts = 0; sev = 'unknown' }
      else if ((sex === 'female' && hb < 8) || (sex !== 'female' && hb < 9)) { sevPts = 2; sev = 'severe' }
      else if ((sex === 'female' && hb < 10) || (sex !== 'female' && hb < 11)) { sevPts = 1; sev = 'moderate' }
      else { sevPts = 0; sev = 'none' }
      vPts += sevPts; vRows.push(pt('Anemia (sex-adjusted)', sevPts, hb !== null ? 'Hb ' + hb + ' (' + sev + ')' : 'unknown'))
    }
    { const b = blasts !== null && blasts >= 2 ? 1 : 0; vPts += b; vRows.push(pt('Circulating blasts ≥2%', b, blasts !== null ? blasts + '%' : 'unknown')) }
    { const c = symptoms ? 2 : 0; vPts += c; vRows.push(pt('Constitutional symptoms', c, '')) }
    { const ky = karyo === 'very_high' ? 4 : (karyo === 'unfavorable' ? 3 : 0); vPts += ky; vRows.push(pt('Cytogenetics (VHR 4 / unfavorable 3)', karyo ? ky : '?', String(karyo || 'unknown'))) }
    { const noCalr = !calrType1 ? 2 : 0; vPts += noCalr; vRows.push(pt('Absence of CALR type-1/like', noCalr, calrType1 ? 'CALR type1 present' : '')) }
    { const h1 = hmr.length === 1 ? 2 : 0; const h2 = hmr.length >= 2 ? 3 : 0; vPts += h1 + h2; vRows.push(pt('HMR mutations (1 = 2 pts, ≥2 = 3 pts)', (h1 + h2) || 0, hmr.join(', '))) }
    let vTier: RiskTier, vCat: string
    if (vPts === 0) { vCat = 'Very low'; vTier = 'vlow' }
    else if (vPts <= 2) { vCat = 'Low'; vTier = 'low' }
    else if (vPts <= 4) { vCat = 'Intermediate'; vTier = 'int' }
    else if (vPts <= 8) { vCat = 'High'; vTier = 'high' }
    else { vCat = 'Very high'; vTier = 'vhigh' }
    out.tools.mipss70v2 = {
      key: 'mipss70v2', name: 'MIPSS70+ v2.0', applicable: true, category: vCat + ' risk', tier: vTier, total: vPts, points: vRows,
      note: 'Karyotype- and mutation-enhanced 5-tier model for transplant-age PMF.',
      evidence: '10-yr survival: very low ≈92%, low ≈56%, intermediate ≈37%, high ≈13%, very high ≈7%.', citation: 'Tefferi 2018',
    }

    const hasMol = hmr.length > 0 || v.calr !== undefined || v.jak2_v617f !== undefined
    const hasKaryo = !!karyo
    if (hasKaryo && hasMol) out.primaryKey = 'mipss70v2'
    else if (hasMol) out.primaryKey = 'mipss70'
    else if (hasKaryo || plt !== null || transfusion) out.primaryKey = 'dipss_plus'
    else out.primaryKey = 'dipss'
    const seq = ['mipss70v2', 'mipss70', 'dipss_plus', 'dipss']
    out.order = [out.primaryKey].concat(seq.filter((k) => k !== out.primaryKey))

    if (!hasKaryo) out.missing.push('karyotype_risk')
    if (hmr.length === 0 && v.jak2_v617f === undefined) out.missing.push('hmr_mutations')
    if (hb === null) out.missing.push('hemoglobin')
    return out
  }

  return out
}

export interface ClassifyResult {
  merged: { variables: Variables; sources: Record<string, SourceTag> }
  diagnosis: Diagnosis
  prognosis: Prognosis
}
export function classify(structured: Variables, extracted: Extraction): ClassifyResult {
  const merged = mergeSources(structured, extracted)
  const diagnosis = diagnose(merged.variables)
  const prognosis = prognose(diagnosis, merged.variables)
  return { merged, diagnosis, prognosis }
}

// ---------------------------------------------------------------- LLM (stage 1)
export interface PromptInputs { [k: string]: VarValue | undefined; clinical_note?: string; pathology_report?: string }

// Every schema field can appear in free text, so ALL are extractable. The
// `source` designation only drives default provenance tagging and form priority
// (a manually-entered structured value outranks an extracted note/pathology one)
// — it must NOT gate what the model is asked for. In the original EHR pipeline
// `struct` fields (labs, demographics, molecular) came from a database and were
// excluded from extraction; in this web app free text is the ONLY source, so
// they must all be extracted or the fields would stay empty.
const EXTRACTABLE_FIELDS = FIELDS

function extractionInstructions(): string {
  return EXTRACTABLE_FIELDS.map((f) => {
    const t = f.type === 'enum' ? 'one of [' + (f.options || []).join(', ') + ']'
      : f.type === 'list' ? 'array from [' + (f.options || []).join(', ') + ']'
      : f.type === 'bool' ? 'true/false' : f.type
    return '  "' + f.key + '": ' + t + (f.unit ? '  (' + f.unit + ')' : '') + '  — ' + f.label
  }).join('\n')
}

export function buildPrompt(inputs: PromptInputs): { system: string; user: string } {
  const note = (inputs.clinical_note || '').trim()
  const path = (inputs.pathology_report || '').trim()
  const known: Record<string, VarValue> = {}
  ;['age', 'sex', 'hemoglobin', 'hematocrit', 'wbc', 'platelets', 'ldh', 'peripheral_blasts', 'jak2_v617f', 'calr', 'mpl', 'karyotype_risk'].forEach((k) => {
    const val = inputs[k]
    if (val !== undefined && val !== null && val !== '') known[k] = val
  })
  const system = 'You are a hematopathology information-extraction assistant supporting an MPN ' +
    '(myeloproliferative neoplasm) phenotyping pipeline. Read the clinical note and pathology / bone-marrow ' +
    'biopsy report and extract structured variables. Extract ONLY what is stated or directly implied; use null ' +
    'when a variable is not mentioned. Do NOT diagnose in the variables. Map every value to the exact schema keys ' +
    'and allowed values. Extract EVERY value that appears in the text, including laboratory values ' +
    '(hemoglobin, hematocrit, WBC, platelets, LDH), age and sex. For each extracted variable also record its ' +
    'source: "pathology" if it came from the pathology report, otherwise "note"; if a value appears in BOTH the ' +
    'pathology report and the clinical note, record its source as "pathology".'
  const user = '## Schema (keys → type)\n' + extractionInstructions() +
    '\n\n## Structured values already on file (for context; do not re-extract, do not contradict)\n' +
    (Object.keys(known).length ? JSON.stringify(known) : '(none)') +
    '\n\n## Clinical note\n' + (note || '(none provided)') +
    '\n\n## Pathology / bone-marrow biopsy report\n' + (path || '(none provided)') +
    '\n\nReturn a single JSON object with exactly these keys: ' +
    '"variables" (object of schema key → extracted value, omit or null when absent), ' +
    '"sources" (object of schema key → "note"|"pathology"), ' +
    '"impression" (≤1 sentence, the report\'s stated impression if any, else ""), ' +
    '"rationale" (2–3 sentences citing the specific phrases you extracted from). ' +
    'Output JSON only, no prose.'
  return { system, user }
}

export function variablesJsonSchema(dialect: 'openai' | 'gemini') {
  const props: Record<string, unknown> = {}
  const order: string[] = []
  EXTRACTABLE_FIELDS.forEach((f) => {
    const key = f.key
    order.push(key)
    if (f.type === 'number') props[key] = { type: dialect === 'gemini' ? 'NUMBER' : 'number', description: f.label, nullable: true }
    else if (f.type === 'bool') props[key] = { type: dialect === 'gemini' ? 'BOOLEAN' : 'boolean', description: f.label, nullable: true }
    else if (f.type === 'list') props[key] = { type: dialect === 'gemini' ? 'ARRAY' : 'array', items: { type: dialect === 'gemini' ? 'STRING' : 'string', enum: f.options }, description: f.label, nullable: true }
    else if (f.type === 'enum') props[key] = { type: dialect === 'gemini' ? 'STRING' : 'string', enum: f.options, description: f.label, nullable: true }
    else props[key] = { type: dialect === 'gemini' ? 'STRING' : 'string', description: f.label, nullable: true }
  })
  if (dialect === 'gemini') {
    // Non-empty `sources` object (Gemini rejects a propertyless OBJECT) so per-field
    // note/pathology provenance is preserved on Gemini as well as OpenAI/Anthropic.
    const sourceProps: Record<string, unknown> = {}
    order.forEach((k) => { sourceProps[k] = { type: 'STRING', enum: ['note', 'pathology'], nullable: true } })
    return {
      type: 'OBJECT',
      properties: {
        variables: { type: 'OBJECT', properties: props, propertyOrdering: order },
        sources: { type: 'OBJECT', properties: sourceProps, propertyOrdering: order },
        impression: { type: 'STRING' },
        rationale: { type: 'STRING' },
      },
      required: ['variables', 'rationale'],
      propertyOrdering: ['variables', 'sources', 'impression', 'rationale'],
    }
  }
  return {
    type: 'object',
    properties: {
      variables: { type: 'object', properties: props },
      sources: { type: 'object' },
      impression: { type: 'string' },
      rationale: { type: 'string' },
    },
    required: ['variables', 'rationale'],
  }
}

export function anthropicToolSchema() {
  const props: Record<string, unknown> = {}
  EXTRACTABLE_FIELDS.forEach((f) => {
    const key = f.key
    if (f.type === 'number') props[key] = { type: ['number', 'null'], description: f.label }
    else if (f.type === 'bool') props[key] = { type: ['boolean', 'null'], description: f.label }
    else if (f.type === 'list') props[key] = { type: ['array', 'null'], items: { type: 'string', enum: f.options }, description: f.label }
    else if (f.type === 'enum') props[key] = { type: ['string', 'null'], enum: (f.options || []).concat([null as unknown as string]), description: f.label }
    else props[key] = { type: ['string', 'null'], description: f.label }
  })
  return {
    name: 'record_mpn_variables',
    description: 'Record structured MPN variables extracted from the note and pathology report.',
    input_schema: {
      type: 'object',
      properties: {
        variables: { type: 'object', properties: props },
        sources: { type: 'object', additionalProperties: { type: 'string', enum: ['note', 'pathology'] } },
        impression: { type: 'string' },
        rationale: { type: 'string' },
      },
      required: ['variables', 'rationale'],
    },
  }
}

function extractJSON(text: string | null | undefined): unknown {
  if (!text) return null
  try { return JSON.parse(text) } catch { /* fall through */ }
  const a = text.indexOf('{'), b = text.lastIndexOf('}')
  if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)) } catch { /* fall through */ } }
  return null
}

function friendlyError(provider: ProviderKey, status: number, body: string): string {
  const label = PROVIDERS[provider]?.label || provider
  const snippet = (body || '').slice(0, 300)
  if (status === 401 || status === 403) return label + ': the API key was rejected (401/403). Check the key and that it has access to this model.'
  if (status === 429) return label + ': rate-limited or out of quota (429). Wait a moment or check your billing.'
  if (status === 404) return label + ': model not found (404). Pick a different model id.'
  if (status === 400) return label + ' (400): ' + snippet
  return label + ' ' + status + ': ' + snippet
}

export async function callLLM(cfg: LLMConfig, inputs: PromptInputs): Promise<LLMResult> {
  const prompt = buildPrompt(inputs)

  if (cfg.provider === 'anthropic') {
    const tool = anthropicToolSchema()
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': cfg.key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: cfg.model, max_tokens: 1500, system: prompt.system,
        tools: [tool], tool_choice: { type: 'tool', name: 'record_mpn_variables' },
        messages: [{ role: 'user', content: prompt.user }],
      }),
    })
    if (!res.ok) throw new Error(friendlyError('anthropic', res.status, await res.text()))
    const data = await res.json()
    const block = (data.content || []).find((c: { type: string }) => c.type === 'tool_use')
    if (block && block.input) return { raw: block.input, provider: 'anthropic', model: cfg.model }
    const textBlock = (data.content || []).find((c: { type: string }) => c.type === 'text')
    const parsed = extractJSON(textBlock && textBlock.text)
    if (parsed) return { raw: parsed, provider: 'anthropic', model: cfg.model }
    throw new Error('Anthropic returned no structured output.')
  }

  if (cfg.provider === 'gemini') {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(cfg.model) + ':generateContent?key=' + encodeURIComponent(cfg.key)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: variablesJsonSchema('gemini') },
      }),
    })
    if (!res.ok) throw new Error(friendlyError('gemini', res.status, await res.text()))
    const data = await res.json()
    const cand = data.candidates && data.candidates[0]
    const partText = cand && cand.content && cand.content.parts && cand.content.parts.map((p: { text?: string }) => p.text || '').join('')
    const parsed = extractJSON(partText)
    if (parsed) return { raw: parsed, provider: 'gemini', model: cfg.model }
    throw new Error('Gemini returned unparseable output' + (cand && cand.finishReason ? ' (finishReason: ' + cand.finishReason + ')' : '') + '.')
  }

  // OpenAI
  const openaiBody: Record<string, unknown> = {
    model: cfg.model,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ],
  }
  if (!/^o\d/i.test(cfg.model)) openaiBody.temperature = 0
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + cfg.key },
    body: JSON.stringify(openaiBody),
  })
  if (!res.ok) throw new Error(friendlyError('openai', res.status, await res.text()))
  const data = await res.json()
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
  const parsed = extractJSON(content)
  if (parsed) return { raw: parsed, provider: 'openai', model: cfg.model }
  throw new Error('OpenAI returned unparseable output.')
}

// ---------------------------------------------------------------- examples
export interface Example { label: string; inputs: PromptInputs }
export const EXAMPLES: Record<string, Example> = {
  pv: {
    label: 'PV — 62M erythrocytosis',
    inputs: {
      age: 62, sex: 'male', hemoglobin: 19.4, hematocrit: 57, wbc: 12.1, platelets: 498, ldh: 245, ldh_uln: 250, peripheral_blasts: 0, epo: 'low',
      jak2_v617f: 'positive', jak2_exon12: 'negative', calr: 'negative', mpl: 'negative',
      bm_cellularity: 'hypercellular', megakaryocyte_pattern: 'pleomorphic', reticulin_fibrosis_grade: '1', panmyelosis: true, red_cell_mass: 'increased',
      constitutional_symptoms: false, splenomegaly: true, spleen_cm: 3, prior_thrombosis: false, cv_risk_factors: true,
      clinical_note: '62-year-old man referred for evaluation of erythrocytosis noted on routine labs. He reports aquagenic pruritus after hot showers, occasional headaches and facial plethora. No prior arterial or venous thrombosis. History of hypertension, on lisinopril. Physical exam notable for ruddy complexion and a spleen palpable ~3 cm below the left costal margin. No B symptoms.',
      pathology_report: 'Bone marrow aspirate and core biopsy: markedly hypercellular for age (~90% cellularity) with trilineage panmyelosis. Erythroid and granulocytic hyperplasia. Megakaryocytes increased and pleomorphic, ranging from small to large forms with hyperlobulated nuclei, in loose clusters. Reticulin stain MF-1. No increase in blasts. Iron stores decreased. Findings consistent with a myeloproliferative neoplasm, favor polycythemia vera.',
    },
  },
  et: {
    label: 'ET — 48F thrombocytosis',
    inputs: {
      age: 48, sex: 'female', hemoglobin: 13.5, hematocrit: 40, wbc: 8.9, platelets: 812, ldh: 210, ldh_uln: 250, peripheral_blasts: 0, epo: 'normal',
      jak2_v617f: 'positive', jak2_exon12: 'negative', calr: 'negative', mpl: 'negative',
      bm_cellularity: 'normocellular', megakaryocyte_pattern: 'large_mature', reticulin_fibrosis_grade: '0',
      constitutional_symptoms: false, splenomegaly: false, prior_thrombosis: false, cv_risk_factors: false,
      clinical_note: '48-year-old woman with incidentally discovered thrombocytosis on a pre-operative CBC. Asymptomatic; no bleeding, no thrombosis, no vasomotor symptoms. No splenomegaly on exam. No cardiovascular risk factors. Reactive causes excluded (ferritin normal, CRP normal, no infection or inflammation).',
      pathology_report: "Bone marrow core biopsy: normocellular for age. Marked proliferation of enlarged, mature megakaryocytes with hyperlobulated 'staghorn' nuclei, predominantly loosely scattered. No significant left shift in granulopoiesis or erythropoiesis. Reticulin stain MF-0, no fibrosis. No increase in blasts. Morphology consistent with essential thrombocythemia.",
    },
  },
  mf: {
    label: 'MF — 71M cytopenias + splenomegaly',
    inputs: {
      age: 71, sex: 'male', hemoglobin: 9.1, hematocrit: 28, wbc: 27, platelets: 95, ldh: 540, ldh_uln: 250, peripheral_blasts: 3, epo: 'normal',
      jak2_v617f: 'positive', jak2_exon12: 'negative', calr: 'negative', mpl: 'negative',
      hmr_mutations: ['ASXL1'], karyotype_risk: 'unfavorable', karyotype_detail: 'del(20q), +8',
      bm_cellularity: 'hypercellular', megakaryocyte_pattern: 'atypical_clustered', reticulin_fibrosis_grade: '3', granulocytic_proliferation: true, decreased_erythropoiesis: true,
      constitutional_symptoms: true, splenomegaly: true, spleen_cm: 8, prior_thrombosis: false, cv_risk_factors: false, transfusion_dependent: true,
      clinical_note: '71-year-old man with 6 months of progressive fatigue, drenching night sweats and ~7 kg unintentional weight loss. Increasing early satiety from splenomegaly; spleen palpable 8 cm below the costal margin. Requires intermittent red-cell transfusions. Peripheral smear shows a leukoerythroblastic picture with teardrop cells and 3% circulating blasts.',
      pathology_report: 'Bone marrow core biopsy: megakaryocytic proliferation and atypia with dense clustering; megakaryocytes with hyperchromatic, bulbous and irregularly folded nuclei. Reticulin and collagen fibrosis grade 2–3 (MF-2/3). Granulocytic proliferation with decreased erythropoiesis. Osteosclerosis present. Findings diagnostic of overt primary myelofibrosis.',
    },
  },
}
