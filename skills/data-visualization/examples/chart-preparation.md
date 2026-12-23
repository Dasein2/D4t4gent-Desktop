# Daily character clicks

Save one row per date and character with the requested event filter and time zone. Use click counts for the color scale. Check for duplicate coordinates and null identifiers. Explain any exclusions. For 34 characters over seven days a complete grid has 238 distinct coordinates. Show missing observations as gaps unless zero is justified.

Replace the example result ID and field names with those from the authorized result. Include DataTable when exact counts are requested alongside the heatmap.

```d4-iui
data res_example123 ["add_date","sid","click_cnt"]
<card>
  <title>每日各人物点击量</title>
  <Chart type="heatmap" x="add_date" y="sid" value="click_cnt"/>
  <DataTable/>
</card>
```
