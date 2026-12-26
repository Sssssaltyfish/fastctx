// Primary comparison units are (suite, seed). "bg" means immediate release,
// "adaptive" means ETA only. Every FastCtx scheduling arm has the same guide.
import {prepare as prior} from './study15.mjs'
export const primary=['none','pre','bg','adaptive','merge','local','plan']
export const arms=[...primary,'once','state','coin','flip','post','link','pair','schema','ack']
export const controlled=['dispatch','archive','verify','rendezvous','renewal','balance']
export const natural=['captions','switchyard']
export const field=['buildfarm','riverflow']
export const upstream=['arc','chess']
export const campaigns=['pressroom','observatory']
export const memory=['cutover','newsroom','lockfile','conservation']
export const development=['scheme','sqlglot','near','relay','inproc','flows']
export const suites=[...controlled,...natural,...upstream,...development,...campaigns,...field,...memory]
export async function prepare(suite,cwd,seed){
  if(!Number.isSafeInteger(seed)||seed<0||seed>1000000)throw Error('invalid seed')
  if(controlled.includes(suite))return (await import('./controlled17.mjs')).prepare(suite,cwd,seed)
  if(natural.includes(suite))return (await import('./natural17.mjs')).prepare(suite,cwd,seed)
  if(field.includes(suite))return (await import('./field17.mjs')).prepare(suite,cwd,seed)
  if(upstream.includes(suite))return (await import('./real17.mjs')).prepare(suite,cwd,seed)
  if(campaigns.includes(suite))return (await import('./campaign17.mjs')).prepare(suite,cwd,seed)
  if(memory.includes(suite))return (await import('./memory17.mjs')).prepare(suite,cwd,seed)
  if(!development.includes(suite))throw Error('unknown suite')
  return prior(suite,cwd,'bg')
}
