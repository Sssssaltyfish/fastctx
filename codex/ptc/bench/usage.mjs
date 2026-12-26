// A common comparison scale, independent of the provider's actual billing.
// Reasoning and tool estimates overlap the input and output totals.
const round=x=>+x.toFixed(8)
const integer=x=>Number.isSafeInteger(x)&&x>=0
export function metrics(u,source=0,returned=0){
  const {inputTokens:input,cachedInputTokens:cached,cacheWriteInputTokens:write,
    outputTokens:output,reasoningOutputTokens:reasoning,totalTokens:total}=u
  const plain=input-cached-write
  if(![plain,input,cached,write,output,reasoning,total].every(integer)||reasoning>output||input+output!==total)
    throw Error('usage 字段无效或总量不符')
  const inputUSD=(plain*8+cached*0.4+write*10)/1e6
  return {requests:1,plain,plainUSD:round(plain*8e-6),write,writeUSD:round(write*10e-6),
    cached,cachedUSD:round(cached*0.4e-6),input,inputUSD:round(inputUSD),output,outputUSD:round(output*40e-6),
    total,usd:round(inputUSD+output*40e-6),reasoning,reasoningUSD:round(reasoning*40e-6),
    source,sourceUSD:round(source*40e-6),returned,returnedUSD:round(returned*8e-6)}
}
