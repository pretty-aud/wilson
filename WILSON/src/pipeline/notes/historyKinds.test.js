// History's words for the Pipeline's changes (the assistant's track, build 5).
import { describe, it, expect } from 'vitest'
import { pipelineLinesOf } from './historyKinds'

describe('pipelineLinesOf', () => {
  it('amounts in thousands, an award chance in percent, an empty side as a dash, other fields as they are', () => {
    const lines = pipelineLinesOf({
      entity_type: 'project_deals', action: 'update',
      diff: { bid_budget: { old: 100000, new: 120000 }, award_chance: { old: 50, new: 60 }, actual_budget: { old: null, new: 41000.5 } },
    })
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'Bid budget', from: '100,000', to: '120,000' }),
      expect.objectContaining({ field: 'Award chance', from: '50%', to: '60%' }),
      expect.objectContaining({ field: 'Actual budget', from: '—', to: '41,000.50' }),
    ]))
    const budget = pipelineLinesOf({ entity_type: 'projects', action: 'update', diff: { budget_total: { old: 186000, new: 190000 } } })
    expect(budget).toEqual([expect.objectContaining({ field: 'Budget', from: '186,000', to: '190,000' })])
    const payment = pipelineLinesOf({ entity_type: 'project_payments', action: 'update', diff: { amount: { old: 74400, new: 75000 }, label: { old: 'Final', new: 'Delivery' } } })
    expect(payment).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'Amount', from: '74,400', to: '75,000' }),
      expect.objectContaining({ field: 'Label', from: 'Final', to: 'Delivery' }),
    ]))
  })
})
