# NEXUSENA 2.0 official visual identity

The NEXUSENA X brand asset at `public/nexusena-x.svg` is copied without redrawing or replacing shapes from the owner's Google Drive approved pack:

- Folder: `Logo/NEXUSENA_Identity_2_0`
- Approved source: `NEXUSENA_Official_X_Transparent.svg`
- Source file ID: `1JZpyM9OQYW2yCsL_Kb8UCDKRBU6tNAfu`
- Source URL: https://drive.google.com/file/d/1JZpyM9OQYW2yCsL_Kb8UCDKRBU6tNAfu/view
- Palette: `#0B0F19` `#061524` `#00E0FF` `#4EA8FF` `#8F9BFF` `#6E55C6` `#B9C5CE`

Use the X SVG for the application favicon and compact navigation identity. The primary brand mark is decorative when immediately adjacent to visible NEXUSENA text; keep the product name visible as accessible text. This graphic never represents live telemetry, a vendor certification, or an industrial safety approval. Avoid any unauthenticated plant-control affordance.

## Verification and screenshot provenance

The [README gallery](../README.md) contains captured views of the synthetic dashboard. [Capture PR #97](https://github.com/senanurcetin/ot-sentinel/pull/97) records the gallery revision. The later [mobile-navigation fix](https://github.com/senanurcetin/ot-sentinel/pull/102) has its own regression coverage in [the header test](../src/components/header.test.tsx). The five `nexusena-*` gallery images were retaken in Chromium from the local production build on 30 December 2026, after the brand name change; their "false alarm" verdicts come from the capture session.

Run the existing CI checks before merging. Browser acceptance for a new visual revision covers mobile navigation, desktop header layout and visible focus states.
