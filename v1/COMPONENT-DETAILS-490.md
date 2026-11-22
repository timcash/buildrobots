# Component details

The homepage’s ten renders link into a catalog of 85 components, subparts and materials. Each entry has a stable `/components/<slug>/` address and shows its immediate constituents as scrolling sections. For example, Servomotor opens Stator, which opens Copper, which opens Chalcopyrite. Shared entries such as Copper use the same URL wherever they appear. [Issue #490](https://github.com/advanced-metal-research/gradient-cli/issues/490)

The part names come from the existing render catalog. The breakdowns use illustrative design and material choices, with selected upstream sources. Component and assembly pages reuse media tied to the exact named entry. Unrendered entries show a composition graphic or a mineral formula and description.

Vite generates each page as HTML, with ordinary links that work without JavaScript. The existing `/components/` bookmarks still forward to their homepage sections. Unknown URLs receive a 404 from Cloudflare’s static asset handling. [Cloudflare static site generation](https://developers.cloudflare.com/workers/static-assets/routing/static-site-generation/)

## Material references

- USGS pairs chalcopyrite with copper, bauxite with aluminum, and quartz with glass and fiber optics. Its commodity chapters cover the other ore, mineral and metal examples. [Minerals and Uses](https://www.usgs.gov/programs/mineral-resources-program/minerals-and-uses-activity) · [Mineral Commodity Summaries](https://pubs.usgs.gov/publication/mcs2026)
- The battery cell example uses lithium iron phosphate and graphite with aluminum and copper current collectors. [U.S. Department of Energy lithium-ion assessment](https://www.energy.gov/sites/default/files/2023-07/Technology%20Strategy%20Assessment%20-%20Lithium-ion_0.pdf)
- Quartz is an example upstream source for purified silicon. [U.S. Department of Energy silicon manufacturing overview](https://www.energy.gov/cmei/systems/solar-photovoltaic-manufacturing-basics)
- Electrical steel takes metallurgical-grade silicon instead, usually as ferrosilicon smelted from quartz with iron and carbon. The USGS silicon chapter covers ferrosilicon. [Mineral Commodity Summaries](https://pubs.usgs.gov/publication/mcs2026)
