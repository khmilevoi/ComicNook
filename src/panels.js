// Recursive page segmentation. Work on a downsampled RGBA raster so the
// detector can run offline, independently of the reader and DOM.
(function (root) {
  'use strict';
  function detect({width:W, height:H, data},trace) {
    const whole = [{x:0,y:0,w:1,h:1}];
    if (W < 48 || H < 48 || data.length < W*H*4) return whole;
    const gray = new Uint8Array(W*H);
    const chroma = new Uint8Array(W*H);
    for (let i=0,j=0; i<gray.length; i++,j+=4) {
      const r=data[j],g=data[j+1],b=data[j+2];
      gray[i] = (77*r+150*g+29*b) >> 8;
      // Colour rules can have the same luminance as their surroundings.
      // Measure how much the strongest channel exceeds the runner-up.
      chroma[i]=2*Math.max(r,g,b)+Math.min(r,g,b)-r-g-b;
    }

    function colourGrid() {
      const d=Math.max(2,Math.round(Math.min(W,H)*.008));
      // A scanner may tilt a thin rule a few pixels. Count a scanline
      // at most once in each neighbourhood, even on textured artwork.
      function cuts(vertical,start,end,dark=false) {
        const length=vertical ? W : H;
        const across=vertical ? 1 : W, along=vertical ? W : 1;
        const step=dark ? 2*d : d, delta=step*across;
        const votes=new Int32Array(length+1);
        for(let i=start;i<end;i+=2) {
          let limit=0;
          for(let j=step,p=i*along+j*across;j<length-step;j++,p+=across) {
            const ridge=dark
              ? gray[p]<80 && gray[p]+21<Math.min(gray[p-delta],gray[p+delta])
              : chroma[p]>30 && chroma[p]-21>Math.max(chroma[p-delta],chroma[p+delta]);
            if(!ridge) continue;
            votes[Math.max(limit,j-d)]++;
            limit=j+d+1;
            votes[limit]--;
          }
        }
        // Coalesce the two sides of narrow gutters and ignore page edges.
        const threshold=dark ? .5 : vertical ? .58 : .43;
        const support=threshold*Math.ceil((end-start)/2);
        const bands=[];
        for(let i=0,sum=0;i<length;i++) {
          sum+=votes[i];
          if(sum<support || i<length*.09 || i>length*.91) continue;
          const prev=bands.at(-1);
          if(prev && i-prev.end<=length*.06) prev.end=i;
          else bands.push({start:i,end:i});
        }
        return bands.filter(b=>b.end-b.start<length*.09).map(b=>Math.round((b.start+b.end)/2));
      }

      const rows=cuts(false,0,W);
      if(!rows.length || rows.length>5) return;
      const out=[];
      let top=0,colour=false;
      for(const bottom of [...rows,H]) {
        let cols=cuts(true,top,bottom);
        // A contrasting row can use dark rules in a coloured grid.
        if(cols.length) colour=true;
        else cols=cuts(true,top,bottom,true);
        if(!cols.length) return;
        let left=0;
        for(const right of [...cols,W]) {
          if(right-left<W*.12) return;
          out.push({x:left/W,y:top/H,w:(right-left)/W,h:(bottom-top)/H});
          left=right;
        }
        top=bottom;
      }
      if(colour && out.length<=20) return out;
    }

    // A row of raised or lowered frames can float over a single painting.
    // Vote for long sides first, then verify both short ends within each pair.
    function insetRow(vertical) {
      const length=vertical ? W : H, span=vertical ? H : W;
      const across=vertical ? 1 : W, along=vertical ? W : 1;
      const reach=Math.max(2,Math.round(Math.min(W,H)*.008));
      const samples=112, drift=Math.max(1,Math.round(span*.006));
      function ridge(p,a,b) {
        return (gray[p]>=165 && gray[p]-Math.min(gray[a],gray[b])>=36 &&
          gray[p]-Math.max(gray[a],gray[b])>=8) ||
          (chroma[p]>30 && chroma[p]-Math.max(chroma[a],chroma[b])>21);
      }
      // Each scanline can vote only once per position, including on tilted sides.
      const votes=new Uint8Array(length),hits=new Uint8Array(length*samples);
      for(let j=0;j<samples;j++) {
        const base=Math.floor((j+.5)*span/samples)*along;
        let next=0;
        for(let i=0,p=base;i<length;i++,p+=across) {
          if(!ridge(p,p-Math.min(i,reach)*across,p+Math.min(length-1-i,reach)*across)) continue;
          next=Math.max(next,i-drift);
          for(;next<=i+drift && next<length;next++) {
            votes[next]++;
            hits[next*samples+j]=1;
          }
        }
      }
      function peaks(counts,min,gap) {
        const candidates=[],out=[];
        for(let i=0;i<counts.length;i++) if(counts[i]>=min) candidates.push(i);
        for(const i of candidates.sort((a,b)=>counts[b]-counts[a])) {
          if(!out.some(x=>Math.abs(x-i)<gap)) out.push(i);
          if(out.length>16) return [];
        }
        return out.sort((a,b)=>a-b);
      }
      const sides=peaks(votes,samples*.22,length*.03);
      if(sides.length<2) return;
      if(sides[0]>length*.04) sides.unshift(0);
      if(sides.at(-1)<length*.96) sides.push(length-1);
      const opts=[],radius=Math.max(1,Math.round(length*.006));
      for(const x of sides) for(const r of sides) {
        const w=r-x;
        if(w<length*.085 || w>length*.75 ||
            sides.some(a=>a>x+.062*length && a<r-.062*length && votes[a]>samples*.38)) continue;
        const cross=new Uint8Array(span);
        for(let i=0;i<48;i++) {
          const base=(x+Math.floor((i+.5)*w/48))*across;
          let next=0;
          for(let j=0,p=base;j<span;j++,p+=along) {
            if(!ridge(p,p-Math.min(j,reach)*along,p+Math.min(span-1-j,reach)*along)) continue;
            next=Math.max(next,j-radius);
            while(next<=j+radius && next<span) cross[next++]++;
          }
        }
        const ends=peaks(cross,48*.68,span*.03);
        if(!ends.length) continue;
        // A frame can run off the page at one end.
        if(ends[0]>.065*span) ends.unshift(0);
        if(ends.at(-1)<.935*span) ends.push(span-1);
        let best;
        for(const y of ends) for(const b of ends) {
          const h=b-y;
          if(h<span*.245 || (!y && b===span-1)) continue;
          const start=Math.round(samples*y/span), end=Math.round(samples*b/span);
          let l=0,q=0;
          for(let j=start;j<end;j++) {
            l+=hits[x*samples+j];
            q+=hits[r*samples+j];
          }
          if(!x) l=end-start;
          if(r===length-1) q=end-start;
          if(Math.min(l,q)<(end-start)*.57) continue;
          const top=!y ? .6 : cross[y]/48, bottom=b===span-1 ? .6 : cross[b]/48;
          const rank=top+bottom+(l+q)/(end-start)+.55*h/span;
          if(rank>3.48 && (!best || rank>best.rank)) best={x,r,y,b,rank};
        }
        if(best) {
          best.cuts=ends.filter(j=>cross[j]>=40 && j-best.y>span*.19 && best.b-j>span*.19);
          opts.push(best);
        }
      }
      // Reject isolated highlights, disconnected frames and pieces of larger grids.
      const chosen=[];
      for(const f of opts.sort((a,b)=>b.rank-a.rank)) {
        if(!chosen.some(t=>t.x<f.r && t.r>f.x)) chosen.push(f);
      }
      chosen.sort((a,b)=>a.x-b.x);
      if(chosen.length<3 || chosen[0].x>length*.09 || chosen.at(-1).r<length*.91 ||
          chosen.some((f,i)=>i && f.x-chosen[i-1].r>length*.10) ||
          Math.min(...chosen.map(f=>f.b))-Math.max(...chosen.map(f=>f.y))<span*.08) return;
      // The first row of a grid can have the same silhouette. Check for
      // substantial artwork left outside the group on the opposite axis.
      if(Math.min(...chosen.map(f=>f.y))>span*.29 || Math.max(...chosen.map(f=>f.b))<span*.71 ||
         chosen.filter(f=>f.y<span*.06 && f.b>span*.94).length>chosen.length/2) return;
      for(const {x,r,y,b} of chosen) if((votes[x]+votes[r])*.5/samples>(b-y)/span+.24) return;
      const boxes=[];
      for(let i=0;i<chosen.length;i++) {
        const f=chosen[i];
        // A shared crossbar can divide several adjacent portraits in two.
        // A short line inside just one portrait is often a caption.
        const cut=vertical && f.cuts.find(j=>chosen[i+1]?.cuts.some(k=>Math.abs(k-j)<span*.025));
        if(!cut) { boxes.push(f); continue; }
        const lower=[];
        for(;i<chosen.length;i++) {
          const next=chosen[i],at=next.cuts.find(j=>Math.abs(j-cut)<span*.025);
          if(!at) break;
          boxes.push({...next,b:at});
          lower.push({...next,y:at});
        }
        boxes.push(...lower);
        i--;
      }
      return boxes.map(({x,r,y,b})=>vertical ?
        {x:x/W,y:y/H,w:(r-x)/W,h:(b-y)/H} :
        {x:y/W,y:x/H,w:(b-y)/W,h:(r-x)/H});
    }
    const framed=colourGrid() || insetRow(true) || insetRow(false);
    if(framed) return framed;

    // The original raster and layout-1 heuristics below are unchanged. Only
    // pages that reach this path at every scale can reuse the old Jev result.
    if(trace) trace.compatibleWithLayout1=true;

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
      const min = Math.ceil(vertical ? W*(W>H ? .10 : .12) : H*.09);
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
      // The two edges of a centred inset are not gutters. Its white
      // margins may contain a balloon pointing into the scene.
      let firstCut=0,lastCut=length;
      if (vertical && x===0 && r===W && span<=H*.22) {
        const paper=k=>quiet[k]===1 || quiet[k]===20;
        let left=1,right=length-1;
        while (left<right && paper(left)) left++;
        while (right>left && paper(right)) right--;
        if (left>=min && length-right>=min && Math.abs(left+right-length)<=W*.04 &&
            right-left>=W*.45) {
          const rim=Math.ceil(W*.01);
          firstCut=left+rim;
          lastCut=right-rim;
        }
      }
      // Narrow white gaps can be the space between lines of a caption.
      // Look for repeated dark strokes on white on both sides of the gap.
      function lettering(start,dir) {
        let rows=0;
        for (let k=0;k<Math.ceil(H*.009);k++) {
          let hits=0,p=(y+start+dir*k)*W+x;
          for (let j=1;j<span;j++,p++) {
            const a=gray[p],b=gray[p+1];
            if ((a<=110 && b>=221) || (a>=221 && b<=110)) hits++;
          }
          if (hits>=Math.max(10,span*.08) && ++rows>=2) return true;
        }
        return false;
      }
      // A pencilled outline can fade into the paper after downsampling.
      // Measure both banks over a few pixels to allow small offsets, but
      // only at a nearly empty, white strip.
      function bank(i,dir) {
        let hits=0;
        for(let j=0,p=y*W+x+i*across;j<span;j++,p+=along) {
          const v=gray[p],step=dir*across;
          if(v>=235 && v-Math.min(gray[p+step],gray[p+2*step],gray[p+3*step])>=30) hits++;
        }
        return hits/span;
      }
      let best;
      for (let i=Math.max(min,firstCut); i<length-min && i<=lastCut; i++) {
        if (!quiet[i] || quiet[i]===quiet[i-1]) continue;
        let end=i+1;
        while (end<length && quiet[end]===quiet[i]) end++;
        if (end>length-min || end-i<2 || end-i>length*.16) continue;
        const strength = k => Math.max(edges[k-1],edges[k],edges[k+1]);
        let score=Math.min(strength(i),strength(end));
        if(quiet[i]===1 && end-i>=Math.max(4,Math.max(W,H)*.007) && end-i<=Math.max(W,H)*.032) {
          const a=bank(i+1,-1), b=bank(end-2,1);
          if(Math.min(a,b)>=.42 && Math.max(a,b)>=.65) score=Math.max(score,vertical ? Math.min(a,b) : Math.max(a,b));
          // A borderless panel beside a framed one may have no rim of
          // its own. Require an aligned cut in the preceding row.
          if(vertical && Math.max(a,b)>=.72 && Math.min(a,b)>=.09 &&
             frames.some(f=>Math.abs((f.y+f.h)*H-y)<2 &&
               Math.abs((f.x+f.w)*W-x-(i+end)/2)<W*.012)) score=Math.max(score,.45);
        }
        const narrow = i<ridgeMin || end>length-ridgeMin;
        const partial = quiet[i]===20;
        if(!vertical && quiet[i]===1 && span<W*.30 && length>span*2 && score<.53) continue;
        // On spreads a full portrait can occupy only an eighth of the width.
        const narrowMin=W>H && quiet[i]===1 && end-i>=4 ? .45 : .80;
        if (score<(narrow ? narrowMin : partial ? .45 : quiet[i]>=3 ? .62 : .35)) continue;
        // A coloured outer frame may look like a gutter. Ignore its thin
        // outline and check whether only white page margin lies beyond it.
        if (vertical && narrow) {
          const rim=Math.ceil(W*.008);
          if (x===0 && i<ridgeMin && quiet.subarray(1,i-rim).every(v=>v===1)) continue;
          if (r===W && end>length-ridgeMin && quiet.subarray(end+rim).every(v=>v===1)) continue;
        }
        if (!vertical && span<=W*.5 && (quiet[i]===1 || partial) &&
            end-i<=Math.ceil(H*.005) && lettering(i-1,-1) && lettering(end,1)) continue;
        const cut=Math.round((i+end)/2);
        // Prefer balanced cuts on repeated grids.
        // A partial strip may just end against a tall neighbour. Split the
        // full-length perpendicular gutter first if one exists.
        const rank=partial ? .2 : score+.1*Math.min(cut,length-cut)/length;
        if (!best || rank>best.rank) best={cut,rank,white:quiet[i]===1 ? end-i : 0};
      }
      // Inset panels can use the scene itself as a gutter. Look for
      // two near-continuous dark rims with brighter artwork outside.
      let rim=-1;
      for(let i=min;i<length-min;i++) {
        if(Math.max(edges[i],edges[i+1])<.56) continue;
        let ink=0,left=0,right=0;
        for(let j=0,p=y*W+x+i*across;j<span;j++,p+=along) {
          const v=gray[p];
          if(v<110) ink++;
          if(gray[p-3*across]-v>30) left++;
          if(gray[p+3*across]-v>30) right++;
        }
        if(ink<span*.89) continue;
        if(rim>=0 && right>=span*.7 && i-rim>=Math.max(3,W*.006) && i-rim<W*.03) {
          const cut=Math.round((i+rim)/2);
          const rank=.8+.1*Math.min(cut,length-cut)/length;
          if(!best || best.rank<rank) best={cut,rank,paired:true};
        }
        if(left>=span*.7) rim=i;
      }
      if(best) return best;
      // A shared top border is credible if the area below has matching
      // vertical frames and the upper image does not continue that grid.
      if(!vertical && span>=W*.8 && y===0) {
        let edge=0;
        for(let i=min;i<length-min;i++) if(edges[i]>edges[edge]) edge=i;
        if(edges[edge]>.70 && divider(x,y+edge,r,b,true)?.paired &&
           !divider(x,y,r,y+edge,true)) return {cut:edge,rank:.85};
      }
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
      // A thin rule against an unframed white scene can turn grey when
      // downsampled. Require a valley with paper consistently on one side.
      function paperEdge(cut) {
        let above=0,below=0,valleys=0,strong=0;
        for (let j=0;j<samples;j++) {
          const row=y+cut+offsets[j]-j*length;
          const p=row*W+x+Math.floor((j+.5)*span/samples);
          const a=gray[p-gap*W],c=gray[p+gap*W];
          const v=Math.min(gray[p-W],gray[p],gray[p+W]);
          if (a>=221 && a-v>=55) above++;
          if (c>=221 && c-v>=55) below++;
          if (v+30<Math.min(a,c)) valleys++;
          if (v+75<Math.max(a,c)) strong++;
        }
        if (Math.max(above,below)>=samples*.60 && valleys>=samples*.45 && strong>=samples*.72)
          return (valleys+strong)/(2*samples);
        return 0;
      }
      let faded,junction;
      // In a long strip, artwork can span most of the short axis.
      // Only trust near-continuous rules when there is no gutter.
      const tallColumn=!vertical && span<=W*.30 && length>=span*3;
      const wideRow=vertical && span<=H*.25 && length>=span*3;
      for (let rise=0;rise<=span*.18;rise+=2) {
        // A sloping beam inside a tall panel can look continuous after
        // resampling. Require stronger support than for a straight rule.
        const minimum=tallColumn || wideRow
          ? (tallColumn && rise ? .90 : .85)
          : (rise ? .72 : .60);
        for (const delta of rise ? [rise,-rise] : [0]) {
          for (let j=0;j<samples;j++)
            offsets[j]=j*length+Math.round(delta*((j+.5)/samples-.5));
          const inset=ridgeMin+rise/2+2;
          for (let cut=Math.max(inset,firstCut);cut<length-inset && cut<=lastCut;cut++) {
            let ink=0,paper=0;
            for (let j=0;j<samples;j++) {
              const v=votes[offsets[j]+cut];
              ink+=v&1;
              paper+=v>>1;
            }
            const rank=Math.max(ink,paper)/samples;
            // A dark lower scene can hide part of a tilted frame border.
            // Keep a tentative cut for the column check in split().
            if (!vertical && span>=W*.8 && rise>0 && rise<=gap && ink>=samples*.5 &&
                (!junction || ink>junction.ink)) junction={cut,ink,pad:rise/2};
            if (rank>=minimum && (!best || rank>best.rank)) best={cut,rank,pad:rise ? rise/2+2 : 0};
            if (!best && !vertical && span>=W*.8 && rise<=gap) {
              const contrast=paperEdge(cut);
              if (contrast && (!faded || contrast>faded.rank))
                faded={cut,rank:contrast,pad:rise/2+2,faded:true};
            }
          }
        }
      }
      return best || faded || junction;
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

    // A white gutter may run across several frames and stop at a tall
    // neighbour. Check the seam locally once both sides have been split.
    function paperSeam(start,end,at,vertical) {
      const along=vertical ? W : 1, step=vertical ? 1 : W;
      let hits=0;
      for(let j=start,p=start*along+at*step;j<end;j++,p+=along)
        if(Math.min(gray[p-step],gray[p],gray[p+step])>=221) hits++;
      return hits/(end-start);
    }
    function joinColumns(first,middle,cut) {
      for(let i=first;i<middle;i++) {
        const a=frames[i];
        if(Math.abs((a.y+a.h)*H-cut)>1 || a.w>.45) continue;
        const j=frames.findIndex((b,k)=>k>=middle && Math.abs(b.y*H-cut)<1 &&
          Math.abs(a.x-b.x)<.012 && Math.abs(a.w-b.w)<.012);
        if(j<0 || paperSeam(Math.round(a.x*W),Math.round((a.x+a.w)*W),cut,false)>.64) continue;
        const [b]=frames.splice(j,1);
        const right=Math.max(a.x+a.w,b.x+b.w);
        a.x=Math.min(a.x,b.x);
        a.w=right-a.x;
        a.h=b.y+b.h-a.y;
      }
    }
    const frames=[];
    function split(x,y,r,b,depth) {
      if (depth<9) {
        let row=divider(x,y,r,b,false);
        const col=divider(x,y,r,b,true);
        // Only accept a partial border if the vertical divider is strong
        // below it and disappears above it. Preserve full-height columns.
        if (row?.ink) {
          const lower=col && col.rank<=.8 && divider(x,y+row.cut+row.pad,r,b,true);
          if (!lower || lower.rank<.8 || divider(x,y,r,y+row.cut-row.pad,true)) row=undefined;
          else row.rank=lower.rank;
        }
        if(!depth && row && !col && titleSpread(row)) {
          frames.push(whole[0]);
          return;
        }
        if(!row || row.faded || (col && row.rank+.12<col.rank)) row=joinedRow(x,y,r,b) || row;
        if (row && (!col || row.rank+.12>=col.rank)) {
          const first=frames.length;
          split(x,y,r,y+row.cut+(row.pad||0),depth+1);
          for(const inset of insets) {
            if(inset.x>=x && inset.x+inset.w<=r && Math.abs(y+row.cut-inset.cut)<H*.02)
              frames.push({x:inset.x/W,y:inset.y/H,w:inset.w/W,h:inset.h/H});
          }
          const middle=frames.length;
          split(x,y+row.cut-(row.pad||0),r,b,depth+1);
          if(row.white>=3 && middle-first>1 && frames.length-middle>1) joinColumns(first,middle,y+row.cut);
          return;
        }
        if (col) {
          const first=frames.length;
          split(x,y,x+col.cut+(col.pad||0),b,depth+1);
          const middle=frames.length;
          split(x+col.cut-(col.pad||0),y,r,b,depth+1);
          // When the gutter ends before the bottom of a tall side panel,
          // the last strip on its left spans the foot of both columns.
          if(col.white>=3 && middle-first>1 && frames.length===middle+1) {
            const strip=frames[middle-1],side=frames[middle],at=x+col.cut;
            const top=Math.round(strip.y*H);
            if(top-y>H*.15 && strip.h<side.h*.45 && Math.abs((strip.y+strip.h)*H-b)<1 &&
               Math.abs((strip.x+strip.w)*W-at)<1 &&
               paperSeam(y,top,at,true)>.90 && paperSeam(top,b,at,true)<.55) {
              strip.w=side.x+side.w-strip.x;
              side.h=strip.y-side.y;
              frames[middle-1]=side;
              frames[middle]=strip;
            }
          }
          return;
        }
      }
      // Keep the original framing and page coordinates for the reader.
      if (x===leftEdge) x=0;
      if (r===rightEdge) r=W;
      frames.push({x:x/W,y:y/H,w:(r-x)/W,h:(b-y)/H});
    }
    // Wide black margins can look like panels and dilute the horizontal
    // gutters. Exclude only strips that are uniform over the entire page.
    function darkMargin(start,dir) {
      const tone=gray[start];
      if (tone>35) return 0;
      let width=0;
      function uniform(col) {
        for (let p=col;p<W*H;p+=W) if (Math.abs(gray[p]-tone)>8) return false;
        return true;
      }
      while (width<W && uniform(start+width*dir)) width++;
      if (width<W*.10) return 0;
      // A black title page can have empty sides without a frame.
      const end=Math.min(W,width+Math.ceil(W*.008));
      for (let i=width;i<end;i++) {
        let light=0;
        for (let p=start+i*dir;p<W*H;p+=W) if (gray[p]>=221) light++;
        if (light>=H*.81) return width;
      }
      return 0;
    }
    const left=darkMargin(0,1),right=darkMargin(W-1,-1);
    const trim=W-left-right>=W*.5;
    const leftEdge=trim ? left : 0, rightEdge=trim ? W-right : W;
    split(leftEdge,0,rightEdge,H,0);
    // Discard only blank paper outside a multi-panel grid with long
    // borders. Any ink in the margin (e.g. a balloon) stops the trim.
    function paperMargin(start,dir) {
      for(let i=0;i<W*.16;i++) {
        let ink=0;
        for(let p=start+i*dir;p<W*H;p+=W) if(gray[p]<221) ink++;
        if(!ink) continue;
        if(i<W*.04) return 0;
        let border=0;
        for(let j=0;j<H;j++) {
          const p=j*W+start+i*dir;
          for(let k=0;k<=W*.015;k++) if(gray[p+k*dir]<155) {
            border++;
            break;
          }
        }
        return border>H*.65 ? (i-Math.ceil(W*.008))/W : 0;
      }
      return 0;
    }
    if(!left && !right && frames.some(f=>f.w<=.45 && f.h>.4 && (!f.x || f.x+f.w>=1-1e-8))) {
      const l=paperMargin(0,1),r=paperMargin(W-1,-1);
      if(l && r) for(const f of frames) {
        if(f.x+f.w>=1-1e-8 && f.w>r) f.w-=r;
        if(!f.x && f.w>l) { f.x=l; f.w-=l; }
      }
    }
    return frames.length>20 ? whole : frames;
  }
  const api={detect};
  if (typeof module!=='undefined' && module.exports) module.exports=api;
  else root.PanelDetector=api;
})(globalThis);
