import { Club } from './club.ts'
const c = new Club({open:6,close:23,tz:'Europe/Berlin',week:[2,5],minutes:[30,80],seed:1})
const pool=191
const d=c.dayOf(Date.parse('2027-01-04T12:00:00+01:00'))
const v=c.day(d,pool)
const on=new Array(24).fill(0)
for(const x of v){ for(let m=0;m<x.min;m++){ on[Math.floor(c.hourOf(x.t+m*60000))]+=1/60 } }
console.log(v.length, on.map((x,h)=>h+':'+x.toFixed(1)).join(' '))
console.log(c.hourly(pool).map((x,h)=>h+':'+x.toFixed(1)).join(' '))
