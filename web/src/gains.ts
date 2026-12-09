import type { GainEntry } from './log.ts';

export function gainAt(entries: readonly GainEntry[], time: number): number | null {
  let value = null;
  entries.forEach((entry)=>{
    if(entry.time <= time){
      value = entry.value;
    }
  })

  return value;
}
