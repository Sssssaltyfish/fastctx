import {createHash} from 'node:crypto'

// Include the shell, arguments and quoted whitespace. Scope can distinguish
// working trees or execution profiles when explicitly importing calibration.
export function commandKey(command, scope='') {
  if(typeof command!=='string'||!command.trim()||typeof scope!=='string')return null
  return createHash('sha256').update(JSON.stringify([scope,command])).digest('hex')
}

export class Estimates {
  #history=new Map()
  constructor(samples=[]) {
    for(const {key,ms} of samples)this.observe(key,ms)
  }

  // Pass null on failure, timeout or cancellation. A poll is not a sample.
  observe(key,ms) {
    if(typeof key!=='string'||!key)return
    if(!Number.isFinite(ms)||ms<=0){
      this.#history.delete(key)
      return
    }
    const recent=this.#history.get(key)??[]
    recent.push(ms)
    if(recent.length>8)recent.shift()
    this.#history.set(key,recent)
  }

  #stable(key,elapsedMs) {
    const recent=this.#history.get(key)
    if(!recent||recent.length<5||!Number.isFinite(elapsedMs)||elapsedMs<0)return null
    const lo=Math.min(...recent),hi=Math.max(...recent)
    // Reject short or mixed-speed runs before checking which runs survived.
    // Do not extrapolate a tail from one or two slow executions.
    const surviving=recent.filter(ms=>ms>elapsedMs)
    if(lo<5000||hi>1.75*lo||surviving.length<3)return null
    return {lo,hi,surviving}
  }

  // On a peer's completion only, allow a short grace period for another
  // predictable result. A wrong guess cannot extend the caller's own wait.
  grace(key,elapsedMs,strict=false){
    const stable=this.#stable(key,elapsedMs)
    if(!stable)return 0
    const upper=Math.ceil(stable.hi-elapsedMs+250)
    if(strict)return upper<=2000?upper:0
    const soon=stable.surviving.filter(ms=>ms-elapsedMs<=2000)
    if(soon.length<0.75*stable.surviving.length)return 0
    return Math.min(2000,upper)
  }

  estimate(key,elapsedMs) {
    const window=this.#stable(key,elapsedMs)
    if(!window)return null
    const {lo,hi}=window
    // Pad the observed envelope and round outwards on a fixed grid. These
    // are coarse hints, not confidence limits or a promised completion time.
    const step=hi<60000?5:hi<180000?15:60
    const lower=Math.max(0,Math.floor((lo-lo/10-elapsedMs)/(1000*step)))*step
    const upper=Math.ceil((hi+hi/10-elapsedMs)/(1000*step))*step
    return `~${lower}–${upper}s left`
  }
}
