// Fictional editions; the browser fixture extends this guide with online-only issues.
function exampleProfile() {
  const defaults = [];
  function add(series, chapter, ...numbers) {
    for (const no of numbers) {
      const id = String(900000 + defaults.length);
      defaults.push({id, series, no, chapter, title:series+' #'+no, cover:'https://test.invalid/'+id+'.jpg'});
    }
  }
  add('Orbit', 'north', 1, 2, 3);
  add('Polaris', 'north', 34);
  add('Orbit', 'north', 4, 5, 6);
  add('Orbit', 'south', 7, 8, 9, 10, 11, 12);
  add('Polaris', 'south', 34.1, 34.2);
  add('Comet', 'start', 1, 2);
  add('Comet', 'end', 3);
  add('Tides', 'Other', 1, 2, 3, 4);
  const city = Array.from({length:7},(_,i) => 'city-0'+(i+1));
  return {
    defaults,
    guide:{title:'Путеводитель',tree:[
      {id:'journey',title:'Путь на север',children:[
        {id:'incursions',title:'Северный путь',chapter:'north'},
        {id:'world',title:'Южный путь',chapter:'south'},
      ]},
      {id:'countdown',title:'Путь к секретам',children:[
        {id:'prologue',chapter:'start',before:['comet']},
        {id:'satellites',title:'Спутники',children:[{id:'side-elara',extra:'elara',title:'Elara'}]},
        {id:'end',chapter:'end'}
      ]}
    ]},
    chapterStarts:{
      'orbit-vol-1':[6,28,53,75,95,115,135,155,175,195,215,235],
      comet:[3,17,30],'comet-alt':[4,18,31]
    },
    volumes:[
      {series:'Orbit',first:1,last:12,caption:'Выпуски № 1–12',files:['orbit-vol-1']},
      {series:'Comet',first:1,last:3,caption:'Два издания',files:['comet-alt','comet']},
      {files:['mixed-1'],index:{Polaris:{34:5},Orbit:{1:74,2:97,3:122}}},
      {files:['specials'],index:{Polaris:{'34.1':32,'34.2':70}}},
      {files:['tides'],index:{Tides:{1:4,2:14,3:24,4:34}}}
    ],
    labels:{'mixed-1':'Orbit и Polaris · Том 1','orbit-vol-1':'Orbit · Том 1'},
    nextStory:{'mixed-1':144, comet:44, 'comet-alt':45,tides:44},
    collectedEnds:{specials:{32:45,70:84}},
    extraChapters:{elara:[[4,'Elara #1',15]],comet:[[44,'Comet #0',50]],'comet-alt':[[45,'Comet #0',51]]},
    extraAliases:[['local-comet-alt-45','local-comet-44']],
    coverPages:{'polar-detour':2},
    skipCovers:['polar-v1-preview','polar-v2-preview'],
    curatedArcs:[
      {id:'city',title:'Город',books:city},
      {id:'polar',title:'Polar Trail',issuesOnly:true,children:[
        {id:'polar-v1',title:'Polar Trail · Том 1',books:[
          'polar-v1-preview','polar-v1-001','polar-v1-004','polar-detour','polar-v1-005']},
        {id:'polar-v2',title:'Polar Trail · Том 2',books:['polar-v2-preview','polar-v2-001']},
        {id:'polar-v3',title:'Polar Trail · Том 3',books:['polar-v3-012','polar-v3-001']}
      ]},
      {id:'polar-deluxe',title:'Polar Trail · Deluxe Edition',books:['polar-deluxe-1','polar-deluxe-2']},
      ...['long-title','opening','winter','summer','spring','autumn','manual'].map(id =>
        ({id,books:[id],issuesOnly:['opening','manual'].includes(id)}))
    ],
    routeGroups:[{
      id:'polar',title:'Polar Trail',heading:'Издание первого тома',
      routes:[
        {id:'polar',label:'Отдельные выпуски',caption:'Том 1 · Отдельные выпуски',aliases:['polar-v1']},
        {id:'polar-collected',title:'Polar Trail · Deluxe Edition',label:'Deluxe Edition',
          caption:'Том 1 · Deluxe Edition',source:'polar-deluxe',replace:'polar-v1',
          subtitle:'Polar Trail · Том 1',prepend:['polar-v1-preview']}
      ],
      legacy:[{id:'polar-extras',title:'Дополнения',books:['polar-detour']}]
    }]
  };
}

function librarySource(modules) {
  const {scriptSource} = require('../../tools/script-source.cjs');
  return ['app/profile',...modules].map(scriptSource).join('\n;\n')
    .replace('/* LIBRARY_PROFILE */{}',() => JSON.stringify(exampleProfile()));
}

module.exports = {exampleProfile,librarySource};
