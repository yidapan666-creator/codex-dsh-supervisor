import { recommend } from './insights.mjs'

// Only downgrade an unconfigured, short inspection. Never promote a plan,
// change a saved choice or override an explicit child/model requirement.
export function route(input,saved,previous) {
  if(previous?.autoEconomy)return {...input,reasoning:{profile:'economy'}}
  if(previous||saved||input.reasoning||input.provider||input.model||input.reasoningEffort||
    input.parentRunId||input.authority?.maxDirectChildren||input.maxDirectChildren||
    input.executionBrief?.workstreams?.length>1||input.tokenBudget?.maxTokens>100000||
    input.writerMode==='writer')return input
  return recommend(input.objective).profile==='economy'?{...input,reasoning:{profile:'economy'}}:input
}
