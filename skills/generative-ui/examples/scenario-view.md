# Simulate a change in daily clicks

Use a complete projection with one observed click count per date and character. Replace the example ID and fields with the authorized names. The reader selects one heatmap cell and changes that cell's click count by a hypothetical percentage. The estimate assumes the same exposure and rounds to whole clicks. Keep the original finding separate from this simulation.

```d4-iui
data res_example123 ["add_date","sid","click_cnt"]
<state pct={10}/>
<card>
  <Chart type="heatmap" x="add_date" y="sid" value="click_cnt"/>
  <divider/>
  <title>点击量模拟</title>
  <text>{cell("add_date", selected)} · {cell("sid", selected)}</text>
  <text>假设曝光量不变，点击量变化 {pct}%</text>
  <Slider min={-25} max={25} step={1} bind:value={pct}>
    <SliderControl><SliderTrack><SliderIndicator/><SliderThumb aria-label="点击量变化百分比"/></SliderTrack></SliderControl>
  </Slider>
  <text aria-live="polite">模拟点击量 {round(adjust(cell("click_cnt", selected), pct), 0)} 次</text>
</card>
```
