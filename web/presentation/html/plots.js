import { resolveColors } from "../iui/upstream/core/src/renderer/chart-engine.ts";
import { color as chartColor, init, use } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { LineChart, BarChart, PieChart, ScatterChart, FunnelChart, HeatmapChart } from "echarts/charts";
import { GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, DataZoomComponent } from "echarts/components";
use([CanvasRenderer,LineChart,BarChart,PieChart,ScatterChart,FunnelChart,HeatmapChart,GridComponent,TooltipComponent,LegendComponent,VisualMapComponent,DataZoomComponent]);

const palette=["#3478ed","#099c92","#dfa13f","#8a6edf","#d56676","#478dbb","#879347","#ab688f"];
// Figure elements survive selection, streaming updates and chart/table switches.
// Only a newly arriving answer should draw its curves. Keep axes and values still.
const drawn = new WeakSet();
function firstTrend(node, kind) {
  const card = node.closest(".d4-figure");
  if (!card || drawn.has(card)) return false;
  drawn.add(card);
  return (kind === "line" || kind === "area") && !!card.closest("d4-analysis[data-fresh]")
    && window.matchMedia?.("(prefers-reduced-motion: no-preference)")?.matches;
}
// Axes use the first-seen categories, never sorted copies. dataIndex remains
// the source row even if the results arrive in day-first or person-first order.
export function heatmapOptions({xs,ys,cells},table,cols,width,{ink,muted,panel,accent}) {
  const left=Math.min(156,Math.max(76,Math.floor(width*.18)));
  const cellWidth=(width-left-4)/xs.length;
  const shortDates=cellWidth<72 && xs.every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && d.slice(0,4)===xs[0].slice(0,4));
  const axis={type:"category",axisTick:{show:false},axisLine:{show:false},splitLine:{show:false}};
  const ticks={fontSize:11,margin:7,interval:0,overflow:"truncate"};
  const dates={...axis,data:xs,position:"top",axisLabel:{...ticks,color:muted,
    width:Math.max(30,cellWidth-3),interval:cellWidth<32?"auto":0,formatter:d=>shortDates?d.slice(5):d}};
  const values=cells.map(c=>c[2]).filter(Number.isFinite);
  const min=Math.min(...values),max=Math.max(...values);
  // The lowest observed value still needs a tint distinct from a missing cell.
  const low=chartColor.lerp(.15,[panel,accent]);
  const tall=ys.length>16;
  return {
    grid:{left,right:4,top:26,bottom:tall?26:6,outerBoundsMode:"none"},
    xAxis:tall?[dates,{...dates,position:"bottom"}]:[dates],
    yAxis:{...axis,data:ys,inverse:true,axisLabel:{...ticks,width:left-10,color:ink,interval:ys.length>80?"auto":0}},
    visualMap:{show:false,min,max:min===max?max+1:max,dimension:2,inRange:{color:[low,accent]}},
    tooltip:{trigger:"item",renderMode:"richText",confine:true,backgroundColor:panel,textStyle:{color:ink},
      formatter:({dataIndex:i})=>{
        const [x,y]=cells[i];
        return xs[x]+" · "+ys[y]+"\n"+table.fields[cols[1]]+"   "+String(table.rows[i][cols[1]]??"—");
      }},
    series:[{type:"heatmap",data:cells,itemStyle:{borderWidth:2,borderColor:panel,borderRadius:3},
      emphasis:{itemStyle:{borderColor:ink,borderWidth:2}},
      // Only show complete values. Draw with numbers, read exact projected text.
      label:{show:true,position:"inside",fontSize:11,formatter:({dataIndex:i})=>{
        const text=String(table.rows[i][cols[1]]??"");
        return text.length*7+6<=cellWidth && ys.length<=80?text:"";
      }},
    }],
  };
}

export function plot(node,figure,table,pick,grouped,heatmap) {
  const {kind,x,y}=figure;
  const xi=table.fields.indexOf(x);
  const cols=y.map(f=>table.fields.indexOf(f));
  const labels=grouped?.labels ?? table.rows.map(row=>String(row[xi]??"—"));
  const sourceIndex=p=>grouped ? grouped.groups[p.seriesIndex]?.indices[p.dataIndex] : p.dataIndex;
  const surface=node.closest(".iui-root");
  const trend=kind==="line"||kind==="area";
  let selected;
  const chart=init(node,null,{renderer:"canvas",devicePixelRatio:Math.min(2,window.devicePixelRatio||1)});
  const color=key=>getComputedStyle(node).getPropertyValue(key).trim();
  // Only projected tuples enter these options. Labels and tooltips never use a DOM renderer.
  function paint(){
    // Use the same DESIGN.md palette as neighboring IUI primitives and controls.
    const [ink,muted,edge,panel,...colors]=surface && color("--iui-color-chart-1") ? resolveColors(node,
      ["foreground","muted-foreground","border","surface","chart-1","chart-2","chart-3","chart-4","chart-5","chart-6"]
        .map(name=>"var(--iui-color-"+name+")")) :
      [color("--text")||"#172b44",color("--muted")||"#607188",color("--border")||"#dee6ef",color("--panel")||"#fff",...palette];
    const style={color:muted,fontSize:11};
    const axis={axisLabel:{...style,hideOverlap:true},axisTick:{show:false},axisLine:{lineStyle:{color:edge}},splitLine:{lineStyle:{color:edge,type:"dashed"}}};
    const data=(j,i)=>table.rows[i][j]===null?null:Number(table.rows[i][j]);
    const ring=kind==="pie"||kind==="donut", cone=kind==="funnel", heat=kind==="heatmap", dots=kind==="scatter";
    const narrow=node.clientWidth<460;
    const reveal=firstTrend(node,kind);
    const option={
      animation:false,color:colors,textStyle:{color:ink,fontFamily:getComputedStyle(node).fontFamily},
      tooltip:{trigger:trend?"axis":"item",renderMode:"richText",confine:true,
        axisPointer:{type:"line",snap:true,animation:false,lineStyle:{color:colors[0],opacity:.62,type:"dashed"}},
        transitionDuration:0,backgroundColor:panel,borderColor:edge,textStyle:{color:ink},formatter:params=>{
          const items=Array.isArray(params)?params:[params];
          const lines=[];
          for (const p of items) {
            const index=sourceIndex(p),j=cols[grouped?0:p.seriesIndex];
            if (index===undefined) continue;
            const name=grouped ? grouped.groups[p.seriesIndex].name+" · "+table.fields[j] : table.fields[j];
            lines.push(name+"   "+String(table.rows[index][j]??"—"));
          }
          return lines.length ? labels[items[0].dataIndex]+"\n"+lines.join("\n") : "";
      }},
    };
    if(ring||cone) {
      const dataSet=labels.map((name,i)=>({name,value:data(cols[0],i)}));
      option.series=[{type:cone?"funnel":"pie",data:dataSet,sort:"none",radius:[kind==="donut"?"48%":"0%","70%"],
        label:{show:labels.length<13,position:cone?"inside":"outside",color:cone?"#fff":ink,
          width:narrow?60:116,overflow:"truncate",fontSize:11,formatter:p=>labels[p.dataIndex]},
        itemStyle:{borderWidth:2,borderColor:panel,borderRadius:3}}];
    } else if (heat) {
      Object.assign(option,heatmapOptions(heatmap,table,cols,node.clientWidth,{ink,muted,panel,accent:colors[0]}));
    } else {
      const zoom=labels.length>32&&!dots;
      const multi=!!grouped || y.length>1;
      // A narrow, zoomable time axis can end on a tick just short of the last
      // category. Leave room for half a date even when the last label is hidden.
      const timeAxis=!dots && labels.length>5 && labels.every(v=>/^\d{4}-\d\d-\d\d$/.test(v));
      option.grid={left:8,right:timeAxis?36:14,top:multi?44:15,bottom:zoom?45:10,containLabel:true};
      option.xAxis={...axis,type:dots?"value":"category",data:dots?undefined:labels,axisLabel:{...axis.axisLabel,width:narrow?72:122,overflow:"truncate"}};
      option.yAxis={...axis,type:"value",scale:dots};
      if(zoom) option.dataZoom=[{type:"slider",height:16,bottom:4,filterMode:"none",showDetail:false}];
      if(multi)option.legend={type:"scroll",top:4,bottom:"auto",textStyle:{color:ink}};
      const series=grouped?.groups ?? cols.map((_,i)=>({name:y[i]}));
      option.series=series.map(({name,indices},index)=>({
        name,type:kind==="area"?"line":kind,
        ...(reveal && {animation:true,animationDuration:440,animationEasing:"cubicOut",animationDurationUpdate:0}),
        data:labels.map((_,i)=>{
          const row=indices ? indices[i] : i;
          if(row===undefined)return null;
          return dots ? [data(xi,row),data(cols[index],row)] : data(cols[grouped?0:index],row);
        }),
        ...(kind==="area" && {areaStyle:{opacity:.14}}),
        barMaxWidth:54,showSymbol:!!grouped || labels.length<=50,symbolSize:dots?10:7,
        itemStyle:{borderRadius:kind==="bar"?[5,5,0,0]:0},lineStyle:{width:2.5},connectNulls:false,
      }));
    }
    chart.setOption(option,true);
    if (heat && selected!==undefined) chart.dispatchAction({type:"highlight",seriesIndex:0,dataIndex:selected});
  }
  try { paint(); } catch (error) { chart.dispose(); throw error; }
  chart.on("click",p=>{
    const source=sourceIndex(p);
    if(p.componentType==="series" && Number.isInteger(source))pick(source);
  });
  const observer=new ResizeObserver(()=>{
    if (chart.getWidth()===node.clientWidth && chart.getHeight()===node.clientHeight) return;
    chart.resize();
    if (heatmap) paint();
  });
  observer.observe(node);
  const theme=new MutationObserver(paint);
  theme.observe(document.documentElement,{attributes:true,attributeFilter:["class","data-theme"]});
  if(surface)theme.observe(surface,{attributes:true,attributeFilter:["class","data-iui-scheme","style"]});
  return {
    select(index){
      selected=index;
      chart.dispatchAction({type:"downplay"});
      chart.dispatchAction({type:"highlight",...(grouped?.positions[index] ?? {dataIndex:index})});
    },
    dispose(){observer.disconnect();theme.disconnect();chart.dispose()}
  };
}
