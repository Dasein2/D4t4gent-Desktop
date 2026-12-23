---
name: data-visualization
description: Bind charts, metrics and tables to authorized saved results in d4-iui.
---

# Data visualization

Honor the requested chart, units and grouping. Check completeness, time zone and grain. Keep different populations separate, verify denominators before showing shares and disclose gaps or provisional dates. Preserve the source's numeric precision.

When interactive answers are enabled, put exact saved data declarations at the start of the first d4-iui block. Use empty Chart, DataTable and Metric tags in the layout. For multiple results set dataset to the zero-based declaration index on each component. Use exact field names. Never paste observations or chart options into markup.

For a heatmap use two dimensions and one numeric measure, with one row per coordinate. For daily clicks by character use <Chart type="heatmap" x="add_date" y="sid" value="click_cnt"/>. Keep totals out of the grid. If the grain is ambiguous, explain the limitation and offer a DataTable of the authorized projection when permitted. Keep conclusions and evidence in prose. Leave rendering status to the host.
