const shapes = {
  plus:'M12 5v14M5 12h14', x:'M6 6l12 12M18 6 6 18', down:'m6 9 6 6 6-6', right:'m9 6 6 6-6 6',
  file:'M6 3h8l4 4v14H6zM14 3v5h4', folder:'M3 6h6l2 2h10v11H3z',
  folderPlus:'M3 6h6l2 2h10v11H3zM12 11v5m-2.5-2.5h5', newFile:'M5 3h8l4 4v4M13 3v5h4M5 3v18h8m5-7v7m-3.5-3.5h7',
  search:'m20 20-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z',
  theme:'M20 14a8 8 0 0 1-10-10 8.5 8.5 0 1 0 10 10z', sun:'M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  play:'m7 4 13 8-13 8z', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 7v5l3 2',
  layers:'m12 3 9 5-9 5-9-5zM3 12l9 5 9-5m-18 4 9 5 9-5', edit:'m4 20 4-1L20 7l-3-3L5 16z',
  upload:'M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4', download:'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
  more:'M5 12h.01M12 12h.01M19 12h.01', code:'m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  check:'m4 12 5 5L20 6', split:'M3 4h18v16H3zM9 4v16', console:'M3 5h18v14H3zM6 9l3 3-3 3m5 0h5',
  key:'M2 6h20v12H2zM5 10h.01M8 10h.01M11 10h.01M14 10h.01M17 10h.01M6 14h2m2 0h6',
  book:'M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1zm0 0v14',
  arrow:'M5 12h14m-6-6 6 6-6 6', external:'M14 4h6v6m0-6L10 14m0-10H4v16h16v-6',
  bulb:'M8 16l-2-3a7 7 0 1 1 12 0l-2 3m-8 0h8m-7 3h6m-5 2h4', activity:'M2 12h5l3-7 4 14 3-7h5',
  checkFile:'M5 3h9l4 4v4M14 3v5h4M5 3v18h8m1-5 2 2 5-5', settings:'M4 8h16M4 16h16M8 5v6m8 2v6',
  trash:'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14m-8 3v7m4-7v7',
} as const
export type StudioGlyph = keyof typeof shapes
export function Glyph({name, size=18}:{name:StudioGlyph;size?:number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={name==='play'?'currentColor':'none'} stroke="currentColor" strokeWidth={name==='more'?3.2:1.65} strokeLinecap="round" strokeLinejoin="round"><path d={shapes[name]}/></svg>
}
export function FileGlyph({path}:{path:string}) {
  const ext = path.split('.').pop() || ''
  if (ext === 'py') return <svg className="r10-file-type" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none">
    <path fill="currentColor" d="M11 2C7 2 7 3.4 7 5v2h5v1H5.9C3.3 8 2 9.8 2 12.3 2 15.4 3.8 17 6 17h1v-3c0-2.1 1.6-3.5 3.7-3.5h4c1.7 0 2.8-1.1 2.8-2.7V5c0-2.2-2.5-3-6.5-3Z"/><circle cx="10" cy="4.7" r=".85" fill="var(--r10-paper)"/><path fill="currentColor" opacity=".72" d="M18 7h-1v1.2c0 2.1-1.6 3.5-3.7 3.5H10c-1.7 0-2.8 1.1-2.8 2.7v3.4c0 2.2 2.1 3.9 6.3 3.9 3.5 0 4.7-1.4 4.7-3.3v-2h-5v-1h5.1c2.6 0 3.7-1.6 3.7-4.1C22 8.8 20.3 7 18 7Z"/><circle cx="15" cy="19" r=".85" fill="var(--r10-paper)"/>
  </svg>
  return <span className="r10-file-type"><Glyph name={['js','ts','css','html','json'].includes(ext)?'code':'file'} size={15}/></span>
}
