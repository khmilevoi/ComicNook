// Recursive page segmentation. Work on a downsampled RGBA raster so the
// detector can run offline, independently of the reader and DOM.
(function (root) {
  'use strict';
  function detect({width:W, height:H, data}) {
    const whole = [{x:0,y:0,w:1,h:1}];
    if (W < 48 || H < 48 || data.length < W*H*4) return whole;
    const gray = new Uint8Array(W*H);
    for (let i=0,j=0; i<gray.length; i++,j+=4)
      gray[i] = (77*data[j]+150*data[j+1]+29*data[j+2]) >> 8;

    // At a tilted T junction the long stem can score higher than the
    // crossbar, especially when balloons cover the centre of the latter.
    // Vote with centres of narrow white runs, not individual bright pixels.
    function gutterLine(vertical,minimum) {
      const span=vertical ? H : W, length=vertical ? W : H;
      const stride=vertical ? 1 : W, along=vertical ? W : 1;
      const samples=96, points=[];
      for (let j=0;j<samples;j++) {
        const base=Math.floor(span*(j+.5)/samples)*along;
        for (let i=1;i<length-1;i++) {
          if (gray[base+i*stride]<220) continue;
          const start=i;
          while(i<length && gray[base+i*stride]>=220) i++;
          const width=i-start;
          if (width<Math.max(3,W*.006) || width>W*.032 || i>=length) continue;
          points.push({j,center:(start+i)/2,width});
        }
      }
      if (points.length<samples*minimum || points.length>samples*20) return;
      const votes=new Uint8Array(length);
      let best;
      for(let rise=-Math.floor(span*.25);rise<=span*.25;rise+=2) {
        votes.fill(0);
        for(const {j,center} of points) {
          const offset=Math.round(center-rise*(j+.5)/samples);
          if(offset<length*.09 || offset>length*.91 ||
             offset+rise<length*.09 || offset+rise>length*.91) continue;
          votes[offset-1]++;
          votes[offset]++;
          votes[offset+1]++;
        }
        for(let i=1;i<length-1;i++) {
          if(votes[i]<samples*minimum || (best && votes[i]<=best.count)) continue;
          best={start:i,rise,count:votes[i]};
        }
      }
      if (!best) return;
      const hits=[];
      let width=0;
      for(const point of points) {
        const t=(point.j+.5)/samples;
        if(Math.abs(point.center-best.start-best.rise*t)>1.5) continue;
        hits.push(point.j);
        width+=point.width;
      }
      // Discard isolated white details in the artwork past the junction.
      const first=hits.find((j,i)=>hits[i+2]-j<=4);
      const last=hits.findLast((j,i)=>j-hits[i-2]<=4);
      if (first===undefined || last===undefined) return;
      return {first:first/samples,last:(last+1)/samples,width:width/hits.length,
        start:best.start/length,rise:best.rise/length};
    }

    function tiltedJunction() {
      const stem=gutterLine(true,.5);
      if (!stem || Math.abs(stem.rise)<.035 || stem.last-stem.first>.92) return;
      const bar=gutterLine(false,.24);
      if (!bar || bar.first>.22 || bar.last<.78 ||
          Math.abs(bar.width-stem.width)>.45*stem.width) return;
      const x=(stem.start+stem.rise*bar.start)/(1-stem.rise*bar.rise);
      const y=bar.start+bar.rise*x;
      const above=stem.first<.08 && Math.abs(stem.last-y)<.065;
      const below=stem.last>.92 && Math.abs(stem.first-y)<.065;
      if (!above && !below) return;
      const frame=polygon=>{
        const xs=polygon.map(p=>p[0]),ys=polygon.map(p=>p[1]);
        const x=Math.min(...xs);
        // A balloon may project above the top edge of the wide lower panel.
        // Keep room for it while retaining the exact polygon for hit testing.
        const y=Math.max(0,Math.min(...ys)-(above && polygon[0]===left ? .05 : 0));
        return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y,polygon};
      };
      const left=[0,bar.start],right=[1,bar.start+bar.rise],joint=[x,y];
      const top=[stem.start,0],bottom=[stem.start+stem.rise,1];
      return above ? [
        frame([[0,0],top,joint,left]),
        frame([top,[1,0],right,joint]),
        frame([left,right,[1,1],[0,1]])
      ] : [
        frame([[0,0],[1,0],right,left]),
        frame([left,joint,bottom,[0,1]]),
        frame([joint,right,[1,1],bottom])
      ];
    }
    const junction=tiltedJunction();
    if(junction) return junction;

    // A matted inset can interrupt a horizontal gutter. Find compact islands
    // surrounded by paper, then check for continuous ink on all four sides.
    // Only keep islands crossed by a gutter between two underlying panels.
    function findInsets() {
      const islands=[], seen=new Uint8Array(gray.length), queue=new Int32Array(gray.length);
      const mat=Math.max(2,Math.round(W*.005));
      let end;
      function add(p) {
        if (gray[p]<218 && !seen[p]) {seen[p]=1;queue[end++]=p;}
      }
      function framed(p,along,inward,n) {
        let hits=0;
        for(let i=0;i<n;i++,p+=along) {
          if (gray[p-mat*inward]<213) continue;
          for(let k=0;k<=mat;k++) if(gray[p+k*inward]<120) {hits++;break;}
        }
        return hits>=n*.77;
      }
      for (let p=0;p<gray.length;p++) {
        if (seen[p] || gray[p]>=218) continue;
        let x=W,y=H,r=0,b=0;
        end=0;
        add(p);
        for(let i=0;i<end;i++) {
          const q=queue[i],u=q%W,v=(q/W)|0;
          x=Math.min(x,u);r=Math.max(r,u);y=Math.min(y,v);b=Math.max(b,v);
          if(u) add(q-1);
          if(u<W-1) add(q+1);
          if(v) add(q-W);
          if(v<H-1) add(q+W);
        }
        const w=r-x+1,h=b-y+1;
        if(w<W*.13 || w>W*.44 || h<H*.10 || h>H*.46 || end<w*h*.16 ||
          x<mat || y<H*.06 || r>=W-mat || b>=H*.94) continue;
        if(!framed(y*W+x,1,W,w) || !framed(b*W+x,1,-W,w) ||
           !framed(y*W+x,W,1,h) || !framed(y*W+r,W,-1,h)) continue;
        function paperOutside(j) {
          let paper=0;
          for(let i=0;i<W;i++) if ((i<x || i>r) && gray[j*W+i]>=218) paper++;
          return paper>(W-w)*.91;
        }
        // A tall panel beside stacked neighbours can also interrupt a
        // gutter. An inset must not align with their outer row boundaries.
        if (paperOutside(y-mat) || paperOutside(b+mat)) continue;
        for(let j=y+mat*3;j<b-mat*3;j++) {
          if (!paperOutside(j)) continue;
          let end=j+1;
          while(end<b && paperOutside(end)) end++;
          if(end-j>=mat && end-j<H*.05) {
            islands.push({x,y,w,h,start:j,end,cut:(j+end)/2});
            break;
          }
          j=end;
        }
      }
      return islands;
    }
    const insets=findInsets();
    // Reconstruct only the strip hidden by the inset. The original raster
    // stays untouched so overlapping parent frames retain their artwork.
    for (const {x,y,w,h,start,end} of insets) {
      for (let j=y;j<y+h;j++) {
        const line=j*W;
        gray.fill(j>=start && j<end ? 255 : 128,line+x,line+x+w);
      }
    }

    // Project quiet strips and perpendicular edges independently. A solid
    // stripe alone might be sky, or a box of text. Look for long transitions
    // on BOTH sides, allowing breaks where balloons overlap the gutter.
    function divider(x,y,r,b,vertical) {
      const length = vertical ? r-x : b-y, span = vertical ? b-y : r-x;
      const across = vertical ? 1 : W, along = vertical ? W : 1;
      // Narrow portraits are valid when a strong gutter spans the row.
      // Keep the larger minimum for ambiguous ridges inside artwork.
      const min = Math.ceil(vertical ? W*.12 : H*.09);
      const ridgeMin = vertical ? Math.ceil(W*.17) : min;
      if (length < min*2) return;
      const edges = new Float32Array(length), quiet = new Uint8Array(length);
      for (let i=1; i<length; i++) {
        let light=0, dark=0, flat=0, edge=0;
        let p=y*W+x+i*across;
        const reference = gray[p+Math.floor(span/2)*along];
        for (let j=0; j<span; j++,p+=along) {
          const v=gray[p];
          if (v>=221) light++;
          if (v<=35) dark++;
          if (Math.abs(v-reference)<=12) flat++;
          if (Math.abs(v-gray[p-across])>=35) edge++;
        }
        edges[i]=edge/span;
        if (light>=span*.81) quiet[i]=1;
        else if (light>=span*.68) quiet[i]=20;
        else if (dark>=span*.87) quiet[i]=2;
        else if (flat>=span*.94) quiet[i]=3+Math.floor(reference/16);
      }
      let best;
      for (let i=min; i<length-min; i++) {
        if (!quiet[i] || quiet[i]===quiet[i-1]) continue;
        let end=i+1;
        while (end<length && quiet[end]===quiet[i]) end++;
        if (end>length-min || end-i<2 || end-i>length*.16) continue;
        const strength = k => Math.max(edges[k-1],edges[k],edges[k+1]);
        const score=Math.min(strength(i),strength(end));
        const narrow = i<ridgeMin || end>length-ridgeMin;
        const partial = quiet[i]===20;
        if (score<(narrow ? .80 : partial ? .45 : quiet[i]>=3 ? .62 : .35)) continue;
        const cut=Math.round((i+end)/2);
        // Prefer balanced cuts on repeated grids.
        // A partial strip may just end against a tall neighbour. Split the
        // full-length perpendicular gutter first if one exists.
        const rank=partial ? .2 : score+.1*Math.min(cut,length-cut)/length;
        if (!best || rank>best.rank) best={cut,rank,white:quiet[i]===1 ? end-i : 0};
      }
      if (best) return best;
      if (length<ridgeMin*2) return;

      // Bleed artwork may have only a thin ink rule, sometimes tilted.
      // Vote for straight ridges across sampled scanlines. Limit the search
      // to shallow angles and require consistent polarity across the page.
      const samples=64, votes=new Uint8Array(samples*length);
      const gap=Math.max(2,Math.round(Math.max(W,H)/180));
      for (let j=0;j<samples;j++) {
        let p=y*W+x+Math.floor((j+.5)*span/samples)*along+gap*across;
        for (let i=gap;i<length-gap;i++,p+=across) {
          const v=gray[p], a=gray[p-gap*across], c=gray[p+gap*across];
          const ink=v<60 && Math.max(a,c)-v>50 && Math.min(a,c)-v>9;
          const paper=v>215 && v-Math.min(a,c)>50 && v-Math.max(a,c)>9;
          if (!ink && !paper) continue;
          const k=j*length+i, mask=ink?1:2;
          votes[k-1]|=mask;
          votes[k]|=mask;
          votes[k+1]|=mask;
        }
      }
      let occupied=0;
      for (let k=0;k<votes.length;k++) if (votes[k]) occupied++;
      if (!occupied || occupied>votes.length*.34) return;
      const offsets=new Int32Array(samples);
      for (let rise=0;rise<=span*.18;rise+=2) {
        for (const delta of rise ? [rise,-rise] : [0]) {
          for (let j=0;j<samples;j++)
            offsets[j]=j*length+Math.round(delta*((j+.5)/samples-.5));
          const inset=ridgeMin+rise/2+2;
          for (let cut=inset;cut<length-inset;cut++) {
            let ink=0,paper=0;
            for (let j=0;j<samples;j++) {
              const v=votes[offsets[j]+cut];
              ink+=v&1;
              paper+=v>>1;
            }
            const rank=Math.max(ink,paper)/samples;
            if (rank>=(rise ? .72 : .60) && (!best || rank>best.rank)) best={cut,rank,pad:rise ? rise/2+2 : 0};
          }
        }
      }
      return best;
    }

    // Two neighbouring panels may sit directly on a full-width scene.
    // The thin shared rule can shift by a pixel between the panels and
    // disappear in a whole-row vote. Check each side of the junction.
    function joinedRow(x,y,r,b) {
      const min=Math.ceil(H*.09), margin=Math.ceil(W*.12);
      if (b-y<2*min || r-x<2*margin) return;
      const gap=Math.max(3,Math.round(W*.018));
      function rule(start,end,at) {
        let best=0;
        for(let j=at-2;j<=at+2;j++) {
          let hits=0;
          for(let i=start,p=j*W+i;i<end;i++,p++) {
            const v=gray[p];
            if(v<95 && (gray[p+2*W]-v>90 ||
              (v<65 && gray[p-W]-v>12 && gray[p+W]-v>12))) hits++;
          }
          best=Math.max(best,hits);
        }
        return best>=(end-start)*.55;
      }
      for(let i=x+margin;i<=r-margin;i++) {
        let hits=0,paper=0,last=-1;
        for(let k=y;k<b;k++) if(gray[k*W+i]>=220) paper++;
        for(let j=y,p=y*W+i;j<b-min;j++,p+=W) {
          if(j>y && gray[p-W]>=220) paper--;
          if(j-y-hits>(b-min-y)*.22) break;
          if(gray[p]>=220 && gray[p-gap]<205 && gray[p+gap]<205) {
            hits++;
            last=j;
            continue;
          }
          if(last!==j-1 || j-y<min || hits<(j-y)*.78) continue;
          // A balloon or a short interruption does not end a column.
          if(paper>(b-j)*.60) continue;
          if(rule(x,i,j) && rule(i,r,j)) return {cut:j-y,rank:1};
        }
      }
    }

    // On title spreads a thin rule above the heading can look like the
    // second edge of a wide gutter. Only veto a page-level cut with
    // full-bleed art above and a single compact band of ink below.
    function titleSpread(row) {
      if(!row.white || row.white<H*.08 || row.cut>H*.65) return false;
      const top=row.cut-Math.floor(row.white/2);
      let bleed=0;
      for(let j=0;j<top;j++) if(gray[j*W]<220 && gray[j*W+W-1]<220) bleed++;
      if(bleed<top*.75) return false;
      let first=H,last=0,ink=0;
      for(let j=row.cut;j<H;j++) {
        let hits=0;
        for(let i=0;i<W;i++) if(gray[j*W+i]<220) hits++;
        ink+=hits;
        if(hits<W*.02) continue;
        first=Math.min(first,j);
        last=j;
      }
      return first<last && last-first<H*.18 && ink<(H-row.cut)*W*.035;
    }

    const frames=[];
    function split(x,y,r,b,depth) {
      if (depth<9) {
        let row=divider(x,y,r,b,false);
        const col=divider(x,y,r,b,true);
        if(!depth && row && !col && titleSpread(row)) {
          frames.push(whole[0]);
          return;
        }
        if(!row || (col && row.rank+.12<col.rank)) row=joinedRow(x,y,r,b) || row;
        if (row && (!col || row.rank+.12>=col.rank)) {
          split(x,y,r,y+row.cut+(row.pad||0),depth+1);
          for(const inset of insets) {
            if(inset.x>=x && inset.x+inset.w<=r && Math.abs(y+row.cut-inset.cut)<H*.02)
              frames.push({x:inset.x/W,y:inset.y/H,w:inset.w/W,h:inset.h/H});
          }
          split(x,y+row.cut-(row.pad||0),r,b,depth+1);
          return;
        }
        if (col) {
          split(x,y,x+col.cut+(col.pad||0),b,depth+1);
          split(x+col.cut-(col.pad||0),y,r,b,depth+1);
          return;
        }
      }
      frames.push({x:x/W,y:y/H,w:(r-x)/W,h:(b-y)/H});
    }
    split(0,0,W,H,0);
    return frames.length>20 ? whole : frames;
  }
  const api={detect};
  if (typeof module!=='undefined' && module.exports) module.exports=api;
  else root.PanelDetector=api;
})(globalThis);

