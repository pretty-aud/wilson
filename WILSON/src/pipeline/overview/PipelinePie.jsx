// =============================================================================
// PipelinePie: the Overview's "Projects" pie, drawn as SVG (WILSON has no
// chart library, and one 192px pie does not need one).
//
// Slices are sized by the number of projects, never by money (two currencies
// cannot share a pie). The key names every slice, so a shade never has to be
// told apart on its own; each entry takes focus and opens its popup upward,
// and the drawing carries one label with every figure for a screen reader.
// Shades run from the first ink down towards the paper, in slice order.
// =============================================================================

import { useId, useState } from 'react'

const SIZE = 192
const RADIUS = 88
const CENTRE = SIZE / 2

/** The ink's share in a slice's shade: 88% for the first, down to 28% for the last. */
export function shadeOf(index, count) {
  return count <= 1 ? 88 : Math.round(88 - (60 * index) / (count - 1))
}

function point(angle) {
  return `${(CENTRE + RADIUS * Math.cos(angle)).toFixed(2)} ${(CENTRE + RADIUS * Math.sin(angle)).toFixed(2)}`
}

function arc(from, to) {
  const large = to - from > Math.PI ? 1 : 0
  return `M ${CENTRE} ${CENTRE} L ${point(from)} A ${RADIUS} ${RADIUS} 0 ${large} 1 ${point(to)} Z`
}

const projects = (n) => `${n} ${n === 1 ? 'project' : 'projects'}`

export default function PipelinePie({ slices, count, moneyText }) {
  const [active, setActive] = useState(null)
  const popId = useId()
  let angle = -Math.PI / 2
  const parts = slices.map((slice, index) => {
    const from = angle
    angle += (2 * Math.PI * slice.count) / count
    return { slice, index, from, to: angle }
  })
  const label = slices.map((s) => `${s.label}: ${projects(s.count)}`).join('; ')
  const shade = (index) => ({ '--plo-shade': `${shadeOf(index, slices.length)}%` })
  const dim = (key) => (active !== null && active !== key ? 'true' : undefined)
  const hover = (key) => ({ onMouseEnter: () => setActive(key), onMouseLeave: () => setActive(null) })

  return (
    <div className="plo-pie">
      <svg className="plo-pie-chart" viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE} height={SIZE} role="img" aria-label={label}>
        {parts.map(({ slice, index, from, to }) => (slices.length === 1
          ? <circle key={slice.key} className="plo-slice" data-dim={dim(slice.key)} style={shade(index)} cx={CENTRE} cy={CENTRE} r={RADIUS} {...hover(slice.key)} />
          : <path key={slice.key} className="plo-slice" data-dim={dim(slice.key)} style={shade(index)} d={arc(from, to)} {...hover(slice.key)} />))}
      </svg>
      <ul className="plo-pie-key">
        {slices.map((slice, index) => (
          <li
            key={slice.key}
            className="plo-pie-entry"
            tabIndex={0}
            data-active={active === slice.key ? 'true' : undefined}
            aria-describedby={active === slice.key ? popId : undefined}
            onFocus={() => setActive(slice.key)}
            onBlur={() => setActive(null)}
            onKeyDown={(e) => { if (e.key === 'Escape' && active === slice.key) { e.stopPropagation(); setActive(null) } }}
            {...hover(slice.key)}
          >
            <span className="plo-swatch" style={shade(index)} aria-hidden="true" />
            <span className="plo-pie-label">{slice.label}</span>
            <span className="plo-pie-count">{slice.count}</span>
            {active === slice.key && (
              <span className="plo-pie-pop" role="tooltip" id={popId}>
                <span className="plo-pie-pop-title">{slice.label}</span>
                <span>{projects(slice.count)}, {slice.percent}%</span>
                {slice.money.length > 0 && <span className="plo-figure">{moneyText(slice.money)}</span>}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
