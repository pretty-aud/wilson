// =============================================================================
// The field names the Pipeline's screens use are the database's own.
//
// COLUMNS below is the agreed list of the new tables' columns. Every field the
// clients table describes, and every key a request may send, must be one of
// them; and every column listed here must be in the table's CREATE TABLE in
// this repository's migrations (so the screens and the database cannot drift
// apart without this file saying so). A field a screen shows that is worked
// out rather than stored is named as such.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { CLIENT_FIELDS, LINK_FIELDS, DEAL_FIELDS, PAYMENT_FIELDS, VIEW_FIELDS, PROJECT_DEAL_COLUMNS, pickFields } from './fields'
import { CLIENT_SELECT, LINK_SELECT, DEAL_SELECT, PAYMENT_SELECT, VIEW_SELECT } from './pipelineData'
import { clientsDescription } from '../clients/clientsTableView'

const STAMPS = ['id', 'created_at', 'created_by', 'updated_at', 'updated_by']
const COLUMNS = {
  clients: [...STAMPS, 'name', 'industry', 'website', 'poc_name', 'poc_email', 'hq_location', 'timezone', 'deleted_at', 'deleted_by'],
  client_links: ['id', 'client_id', 'label', 'url', 'sort_order'],
  project_links: ['id', 'project_id', 'label', 'url', 'sort_order'],
  project_deals: ['id', 'project_id', 'bid_budget', 'actual_budget', 'award_chance'],
  project_payments: ['id', 'project_id', 'label', 'amount', 'due', 'invoiced_on', 'paid_on', 'sort_order'],
  workspace_table_views: [...STAMPS, 'table_key', 'name', 'position', 'config', 'revision', 'revised_by'],
}
// Shown by the clients table, worked out rather than stored.
const WORKED_OUT = ['projects', 'slack_channels', 'revenue_total', 'revenue_ytd']

const listOf = (select) => select.split(',').map(s => s.trim())

describe('the clients table describes the clients columns', () => {
  it('every field is a column of clients, or one worked out', () => {
    const d = clientsDescription({ rows: [], revenueOf: () => ({ revenueTotal: [], revenueThisYear: [] }) })
    for (const f of d.fields) {
      expect(COLUMNS.clients.includes(f.key) || WORKED_OUT.includes(f.key), f.key).toBe(true)
    }
    // ...and every one of the client's own fields has its column on screen.
    for (const key of CLIENT_FIELDS) expect(d.fieldKeys, key).toContain(key)
  })
})

describe('what each request sends and reads is named as the database names it', () => {
  const cases = [
    ['clients', CLIENT_FIELDS, CLIENT_SELECT],
    ['client_links', LINK_FIELDS, `${LINK_SELECT}, client_id`],
    ['project_links', LINK_FIELDS, `${LINK_SELECT}, project_id`],
    ['project_deals', DEAL_FIELDS, DEAL_SELECT],
    ['project_payments', PAYMENT_FIELDS, PAYMENT_SELECT],
    ['workspace_table_views', VIEW_FIELDS, VIEW_SELECT],
  ]
  for (const [table, sends, select] of cases) {
    it(table, () => {
      for (const key of sends) expect(COLUMNS[table], `${table}.${key}`).toContain(key)
      for (const key of listOf(select)) expect(COLUMNS[table], `${table}.${key}`).toContain(key)
    })
  }
  it('a project: only its client and stage', () => {
    expect([...PROJECT_DEAL_COLUMNS]).toEqual(['client_id', 'sales_stage'])
    expect(() => pickFields({ budget_total: 1 }, PROJECT_DEAL_COLUMNS)).toThrow()
  })
})

describe('the migrations, once they create these tables', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const dir = join(here, '../../../supabase/migrations')
  const sql = readdirSync(dir).filter(f => f.endsWith('.sql')).map(f => readFileSync(join(dir, f), 'utf8')).join('\n')
  // The column names a CREATE TABLE gives, its constraint lines left out.
  function created(table) {
    const m = new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${table}\\s*\\(([\\s\\S]*?)\\n\\s*\\);`, 'i').exec(sql)
    if (!m) return null
    return m[1].split('\n')
      .map(l => l.replace(/--.*$/, '').trim())
      .filter(l => l && !/^(constraint|primary|unique|check|foreign|exclude)\b/i.test(l))
      .map(l => l.split(/\s+/)[0].replace(/[",]/g, ''))
  }
  for (const table of Object.keys(COLUMNS)) {
    it(`${table}: every agreed column is in its CREATE TABLE`, () => {
      const cols = created(table)
      // The tables are in the repository (0141 to 0143): one not found is a
      // test that reads nothing, so it fails rather than passing in silence.
      expect(cols, `${table}: no CREATE TABLE found`).not.toBeNull()
      for (const key of COLUMNS[table]) expect(cols, `${table}.${key}`).toContain(key)
    })
  }
})
