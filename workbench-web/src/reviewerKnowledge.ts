import cards from '../../knowledge_base/python_misconceptions.json'

function tokens(text:string){
  return (text.toLowerCase().match(/[a-z_][a-z_0-9]*|[\u3400-\u9fff]+/g)??[]).flatMap(token=>{
    if(!/[\u3400-\u9fff]/.test(token))return [token]
    return Array.from({length:Math.max(1,token.length-1)},(_,i)=>token.slice(i,i+2))
  })
}
function frequencies(words:string[]){
  const counts=new Map<string,number>()
  for(const word of words)counts.set(word,(counts.get(word)??0)+1)
  return counts
}
const docs=cards.map(card=>{
  const words=tokens([card.topic,card.topic,card.example,card.note].join(' '))
  return {card,counts:frequencies(words),length:words.length}
})
const df=frequencies(docs.flatMap(doc=>[...doc.counts.keys()]))
const average=docs.reduce((n,doc)=>n+doc.length,0)/docs.length
export function searchCards(code:string,question:string,error:string){
  const query=frequencies(tokens([code,question,question,error,error,error].join(' ')))
  const hits=docs.map(({card,counts,length})=>{
    let score=0
    for(const [word,q] of query){
      const tf=counts.get(word)
      if(!tf)continue
      const n=df.get(word)!
      const idf=Math.log1p((docs.length-n+.5)/(n+.5))
      score+=idf*(1+Math.log(q))*tf*2.2/(tf+1.2*(.25+.75*length/average))
    }
    return {card,score}
  })
  return hits.filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,3).map(x=>x.card)
}
