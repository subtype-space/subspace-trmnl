import type { MarkupVariant } from '../../types/trmnl/types.js'

export function flightStyles(variant: MarkupVariant): string {
  const logoWidth =
    variant === 'full' ? '320px' : variant === 'half_vertical' ? '200px' : variant === 'half_horizontal' ? '220px' : '160px'
  const logoHeight =
    variant === 'full' ? '140px' : variant === 'half_vertical' ? '90px' : variant === 'half_horizontal' ? '100px' : '70px'

  // TRMNL X helper
  const s = (px: number) => `calc(${px}px * var(--s, 1))`

  const full = variant === 'full'

  return `<style>
  .flight-card { --s: 1; }
  .screen--lg .flight-card { --s: 1.3; }

  /* full variant: header, hero arc, then a single info row, as one vertically centered block.
     The route sits close under the header (the arc's own viewBox already carries headroom for
     the progress label), with a little more air before the info row. */
  .view--full, .view--full .layout, .view--full .columns, .view--full .column, .view--full .markdown { display: flex; flex-direction: column; flex: 1; width: 100%; }
  .view--full .flight-card { justify-content: center; padding: ${s(12)} ${s(40)}; }
  .view--full .flight-arc-wrap { margin-top: ${s(20)}; }
  .view--full .flight-info { margin-top: ${s(28)}; }
  .view--full .flight-top { align-items: center; }
  .flight-arc-wrap { display: flex; align-items: flex-start; gap: ${s(10)}; width: 100%; }
  .flight-arc-wrap .route-line { align-self: center; }
  .arc-end { display: flex; flex-direction: column; align-items: center; min-width: ${s(96)}; }
  .arc-code { font-size: ${s(34)}; font-weight: 800; line-height: 1; }
  .arc-time, .route-time { white-space: nowrap; }
  .arc-time { font-size: ${s(22)}; font-weight: 700; margin-top: ${s(4)}; }
  .arc-end--arr .arc-time { font-weight: 800; }
  .arc-delta { font-size: ${s(15)}; font-weight: 700; margin-top: ${s(2)}; white-space: nowrap; }
  .arc-sched { font-size: ${s(13)}; font-weight: 600; white-space: nowrap; }
  .arc-svg { flex: 1 1 0; min-width: 0; height: auto; display: block; overflow: visible; }
  .view--full .flight-card--globe { justify-content: flex-start; padding: ${s(8)} ${s(40)} ${s(6)}; }
  .screen--lg .view--full .flight-card--globe { padding: ${s(24)} ${s(40)} ${s(16)}; }
  .view:has(.globe-svg), .view:has(.globe-svg) :is(.layout, .columns, .column, .markdown) { display: flex; flex-direction: column; flex: 1; width: 100%; min-height: 0; overflow: visible; }
  .globe-svg { display: block; flex: none; width: calc(100% + ${s(80)}); margin: ${s(4)} calc(${s(40)} * -1) calc(${s(20)} * -1); overflow: visible; }
  .globe-card { position: relative; display: grid; grid-template-columns: 1fr auto 1fr; align-items: start; column-gap: ${full ? 0 : s(6)}; box-sizing: border-box; margin: auto calc(${s(24)} * -1) 0; padding: ${s(10)} ${s(18)} ${s(8)}; background: white; border: ${s(2)} solid black; border-radius: ${s(14)}; white-space: nowrap; }
  .globe-end--arr { text-align: right; }

  /* The half and quadrant maps use the same card in less space. */
  .view--half_vertical .flight-card--globe { justify-content: flex-start; gap: 0; padding: ${s(4)} 0 0; }
  .view--half_vertical .globe-svg { width: calc(100% + 40px); margin: ${s(6)} -20px calc(${s(60)} * -1); }
  .view--half_vertical .globe-card { margin: auto -6px ${s(8)}; padding: ${s(8)} ${s(12)} ${s(6)}; }
  .map-frame { flex: none; width: 50%; box-sizing: border-box; overflow: hidden; border: ${s(2)} solid black; border-radius: ${s(14)}; }
  .map-frame .globe-svg { width: 100%; margin: ${s(6)} 0 0; }
  .flight-card.flight-card--split { flex-direction: row; gap: ${s(16)}; margin: 0; min-height: 0; }
  .split-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }
  .view--half_horizontal .split-info .flight-top { display: flex; gap: ${s(12)}; }
  .view--half_horizontal .split-info .airline-logo { max-width: ${s(170)}; max-height: ${s(76)}; }
  .view--half_horizontal .split-info .flight-meta { gap: ${s(1)}; }
  .view--half_horizontal .split-info .flight-aircraft { display: block; }
  .view--half_horizontal .globe-card { margin: 0; padding: 0; border: none; }
  .view--quadrant .map-frame { width: 47%; }
  .view--quadrant .split-info .flight-meta { align-items: flex-start; text-align: left; margin: 0; max-width: 100%; gap: 0; }
  .split-foot { display: flex; gap: ${s(10)}; font-size: ${s(14)}; font-weight: 600; white-space: nowrap; }
  .globe-code { font-size: ${full ? s(30) : s(24)}; font-weight: 800; line-height: 1; }
  .globe-time { display: block; font-size: ${full ? s(26) : s(19)}; font-weight: 700; line-height: 1.1; }
  .globe-time sup { line-height: 0; }
  .globe-deviation { font-size: ${full ? s(15) : s(13)}; font-weight: 500; line-height: 1.2; }
  .globe-center { text-align: center; }
  .globe-label { font-size: ${full ? s(14) : s(12)}; font-weight: 700; letter-spacing: ${full ? 1.5 : 1}px; line-height: 1.2; }
  .globe-value { font-size: ${full ? s(30) : variant === 'quadrant' ? s(24) : s(20)}; font-weight: 800; line-height: 1.1; }
  .globe-telemetry { display: flex; justify-content: center; gap: ${full ? s(14) : s(8)}; font-size: ${full ? s(16) : s(13)}; font-weight: 500; margin-top: ${s(2)}; }
  .flight-info { display: flex; align-items: baseline; justify-content: space-between; gap: ${s(16)}; width: 100%; }
  .info-primary { display: flex; align-items: baseline; gap: ${s(10)}; }
  .info-primary--past .info-label { font-size: ${s(13)}; }
  .info-primary--past .info-value { font-size: ${s(22)}; font-weight: 700; }
  .info-label { font-size: ${s(15)}; font-weight: 700; letter-spacing: 1.5px; }
  .info-value { font-size: ${s(30)}; font-weight: 800; }
  .info-telemetry { font-size: ${s(18)}; font-weight: 500; margin-left: auto; white-space: nowrap; display: inline-flex; gap: ${s(20)}; }

  /* TRMNL X (screen--lg): same centered block (the --s scale already grows the gaps);
     bump just the logo + header, since the arc + info row already fill the width. */
  .screen--lg .view--full .airline-logo { max-width: ${s(370)}; max-height: ${s(165)}; }
  .screen--lg .view--full .flight-arc-wrap { flex-wrap: wrap; justify-content: space-between; margin-top: ${s(20)}; }
  .screen--lg .view--full .arc-svg { flex: 0 0 100%; order: -1; }
  .screen--lg .view--full .flight-info { margin-top: ${s(30)}; }
  .screen--lg .view--full .airline-name { font-size: ${s(27)}; }
  .screen--lg .view--full .flight-number { font-size: ${s(56)}; }
  .screen--lg .view--full .flight-aircraft { font-size: ${s(19)}; }
  .screen--lg .view--full .flight-status { font-size: ${s(30)}; }
  /* The landed row is quieter on OG, but on X it was lost in the extra height. */
  .screen--lg .view--full .info-primary--past .info-label { font-size: ${s(15)}; }
  .screen--lg .view--full .info-primary--past .info-value { font-size: ${s(28)}; }

  .flight-card { margin: ${variant === 'full' ? '0' : variant === 'half_vertical' ? `${s(12)} 0 0` : variant === 'half_horizontal' ? `${s(8)} 0` : `${s(6)} ${s(8)}`}; padding: ${variant === 'full' ? `${s(12)} ${s(24)}` : '0'}; font-family: 'IBM Plex Sans', 'SF Pro Text', 'Segoe UI', sans-serif; display: flex; flex-direction: column; flex: 1; }
  .flight-details { margin-top: ${variant === 'full' ? s(60) : '0'}; }
  .flight-top { display: flex; align-items: center; gap: ${variant === 'quadrant' ? s(12) : s(20)}; width: 100%; }
  .view--half_horizontal .flight-top { display: grid; grid-template-columns: auto 1fr auto; grid-template-rows: auto auto; align-items: center; column-gap: ${s(16)}; row-gap: ${s(2)}; }
  .view--half_horizontal .airline-logo { grid-column: 1; grid-row: 1; align-self: center; }
  .view--half_horizontal .flight-meta { grid-column: 3; grid-row: 1; }
  .flight-meta { display: flex; flex-direction: column; gap: ${variant === 'quadrant' ? s(2) : s(4)}; align-items: flex-end; text-align: right; margin-left: auto; flex-shrink: 0; }
  /* Header hierarchy: flight number + status lead; airline name and aircraft are supporting text. */
  .airline-name { font-size: ${variant === 'quadrant' ? s(15) : variant === 'full' ? s(24) : s(20)}; font-weight: 600; letter-spacing: 0.2px; }
  .flight-top:not(.flight-top--no-logo) .airline-name:not(.airline-name--tail) { display: none; }
  .flight-number { font-size: ${variant === 'quadrant' ? s(26) : variant === 'full' ? s(48) : s(34)}; font-weight: 800; line-height: 1.05; white-space: nowrap; }
  .flight-aircraft { font-size: ${variant === 'quadrant' ? s(13) : variant === 'full' ? s(17) : s(15)}; font-weight: 500; }
  .flight-adherence { font-size: 0.8em; white-space: nowrap; }
  .view--quadrant .airport-zone { font-size: ${s(11)}; }
  .view--quadrant .flight-meta { max-width: 55%; }
  .view--quadrant .flight-top--no-logo .flight-meta { max-width: 100%; }
  .view--half_horizontal .stat-telemetry { font-size: 0.85em; }
  .airport-zone { font-size: ${s(13)}; font-weight: 600; white-space: nowrap; }
  .flight-status { font-size: ${variant === 'quadrant' ? s(16) : variant === 'full' ? s(26) : s(20)}; font-weight: 700; }
  .flight-route { display: flex; align-items: center; gap: ${s(12)}; width: 100%; font-size: ${variant === 'quadrant' ? s(18) : s(24)}; font-weight: 700; margin: ${variant === 'quadrant' ? `${s(8)} 0 ${s(5)}` : `${s(14)} 0 ${s(8)}`}; }
  .view--half_vertical { display: flex; flex-direction: column; flex: 1; align-items: stretch; width: 100%; }
  .view--half_vertical .flight-card { justify-content: center; gap: ${s(28)}; margin: 0; }
  .view--half_vertical .flight-details { display: flex; flex-direction: column; gap: ${s(14)}; }
  .view--half_vertical .flight-stats { justify-content: space-between; align-items: baseline; margin-top: 0; }
  .view--half_vertical .flight-route { width:100%; margin: 0; }
  .view--half_horizontal .flight-top .flight-route { grid-column: 1 / -1; grid-row: 2; margin: ${s(6)} 0 0; font-size: ${s(20)}; }
  .view--half_horizontal .flight-top .flight-stats { grid-column: 2; grid-row: 1; flex-direction: column; align-items: flex-start; justify-self: center; gap: ${s(2)}; margin-top: 0; font-size: ${s(20)}; }
  .view--half_horizontal .flight-stat-aircraft { font-size: ${s(15)}; font-weight: 500; }
  .view--half_horizontal .airline-name { font-size: ${s(18)}; }
  .view--half_horizontal .flight-number { font-size: ${s(30)}; }
  .view--half_horizontal .flight-aircraft { display: none; }
  .view--half_horizontal .flight-status { font-size: ${s(18)}; }
  .view--half_horizontal .route-plane { font-size: ${s(28)}; }
  /* X gives half_horizontal more height than OG; spend some of it loosening the stacked text blocks. */
  .screen--lg .view--half_horizontal .flight-number { line-height: 1.15; }
  .screen--lg .view--half_horizontal .flight-stats { line-height: 1.25; }
  .screen--lg .view--half_horizontal .route-end { line-height: 1.25; }
  .route-line { flex: 1; height: ${s(2)}; background: black; position: relative; }
  .route-line-flown { height: ${s(3)}; background: black; }
  .route-line-remaining { height: 0; background: none; border-top: ${s(3)} dotted black; }
  .route-line--airborne { height: ${s(4)}; background: #888; border-top: none; }
  .route-plane { font-size: ${variant === 'quadrant' ? s(28) : variant === 'full' ? s(48) : s(36)}; line-height: 1; }
  .route-plane .plane-icon { display: block; margin: 0 auto; }
  .route-estimate { display: block; font-size: ${s(12)}; font-weight: 600; text-align: center; white-space: nowrap; }
  .route-end { display: inline-flex; flex-direction: column; align-items: center; line-height: 1.1; }
  .route-time { font-size: 0.7em; font-weight: 700; margin-top: ${s(2)}; }
  .route-end--arr .route-time { font-weight: 800; }
  .route-delta { font-size: 0.55em; font-weight: 700; white-space: nowrap; }
  .flight-stats { display: flex; flex-wrap: wrap; gap: ${s(4)} ${s(16)}; font-size: ${s(16)}; margin-top: ${s(7)}; }
  .stat-label { font-size: 0.85em; font-weight: 700; letter-spacing: 1px; }
  .stat-value { font-size: 1.15em; font-weight: 800; }
  .stat-item--past .stat-value { font-size: 1em; font-weight: 700; }
  .stat-telemetry { font-weight: 500; white-space: nowrap; display: inline-flex; gap: ${s(14)}; }
  .airport-info { font-weight: 700; }
  .airline-logo { width: 100%; min-width: 0; flex: 0 1 auto; max-width: calc(${logoWidth} * var(--s, 1)); max-height: calc(${logoHeight} * var(--s, 1)); object-fit: contain; }
</style>`
}
