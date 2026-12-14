// DSH 0.3 RC.1 journal projection for offline compatibility checks.
// Never use a transient assistant frame or a visible surface index as a cursor.
import { isDeepStrictEqual } from 'node:util'

export function journalWindow(address, validate) {
  if (!address || typeof validate!=='function') throw Error('Session identity and wire validation required')
  let events = [], more = true, opened = false, invalid = false
  function apply(session, change) {
    if (session!==address) throw Error('Foreign session')
    if (invalid && change.type!=='replace') throw Error('Fresh snapshot required')
    try {
      const live = change.type==='append'
      if (!live && !['prepend','replace'].includes(change.type)) throw Error('Unexpected journal change')
      if (!opened && change.type!=='replace') throw Error('Missing baseline')
      const records = live ? [change.entry] : change.page.records
      if (!live && typeof change.page.hasMore!=='boolean') throw Error('Missing history boundary')
      const page = records.map((row,i)=>{
        if (row.type!=='event') throw Error('Transient or invalid record')
        validate(row.event)
        if (!Number.isSafeInteger(row.event.seq) || row.event.seq<0 ||
            (i && row.event.seq!==records[i-1].event.seq+1)) throw Error('Discontinuous page')
        return structuredClone(row.event)
      })
      const replace = change.type==='replace'
      if (!page.length && !live && change.page.hasMore) throw Error('Empty history gap')
      if (live && !events.length && page[0].seq!==0) throw Error('Missing initial event')
      if (!replace && events.length && page.length) {
        if (live && page[0].seq>events.at(-1).seq+1) throw Error('Live gap')
        if (!live && (page.at(-1).seq<events[0].seq-1 || page.at(-1).seq>events.at(-1).seq))
          throw Error('Invalid prepend boundary')
      }
      if (!live && !replace && !page.length && more) throw Error('Missing older page')
      if (!replace && !live && page.length && events.length && page[0].seq>=events[0].seq) {
        for (const value of page) if (!isDeepStrictEqual(value,events[value.seq-events[0].seq])) throw Error('Conflicting replay')
        return
      }
      if (replace) events = page
      else if (live) {
        if (events.length && page[0].seq<=events.at(-1).seq) {
          if (!isDeepStrictEqual(page[0],events[page[0].seq-events[0].seq])) throw Error('Conflicting replay')
        } else events.push(page[0])
      } else {
        if (!events.length || !more) throw Error('Unrequested older page')
        const count = events[0].seq-page[0].seq
        for (let i=count;i<page.length;i++)
          if (!isDeepStrictEqual(page[i],events[i-count])) throw Error('Conflicting overlap')
        events = page.slice(0,count).concat(events)
      }
      if (!live) more = change.page.hasMore
      opened = true
      invalid = false
    } catch (e) { invalid=true; throw e }
  }
  return {apply, history() {
    if (invalid || !opened || more || (events.length && events[0].seq!==0)) throw Error('Incomplete journal. Re-fetch the authoritative window.')
    return structuredClone(events)
  }}
}
