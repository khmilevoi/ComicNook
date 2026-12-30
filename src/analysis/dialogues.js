// Group lettering, not outlines: tails often connect several balloons.
(function(root) {
  'use strict';
  // Measure ink bands inside a text box in fractions of the page height.
  // Counting changes in either direction also works for light text on black.
  function letterHeight({width:W,height:H,data},{x,y,w,h}) {
    const left=Math.max(0,Math.floor(x*W)),right=Math.min(W,Math.ceil((x+w)*W));
    const top=Math.max(0,Math.floor(y*H)),bottom=Math.min(H,Math.ceil((y+h)*H));
    const heights=[];
    let rows=0;
    for(let row=top;row<bottom;row++){
      let previous=0,changes=0;
      for(let col=left;col<right;col++){
        const i=4*(row*W+col);
        const tone=data[i]+2*data[i+1]+data[i+2];
        // Skip intermediate greys so JPEG noise cannot create extra strokes.
        const side=tone<480 ? -1 : tone>640 ? 1 : 0;
        if(!side) continue;
        if(previous && previous!==side) changes++;
        previous=side;
      }
      // A caption border alone can produce four transitions.
      if(changes>=5) rows++;
      else {
        if(rows>=3) heights.push(rows);
        rows=0;
      }
    }
    if(rows>=3) heights.push(rows);
    if(!heights.length) return;
    heights.sort((a,b)=>a-b);
    const middle=Math.floor(heights.length/2);
    return (heights[middle]+heights[Math.floor((heights.length-1)/2)])/(2*H);
  }

  // OCR can box the bars themselves or just the lettering along either edge.
  // Look for alternating strokes that stay aligned across five scanlines.
  function barcodeLabel({width:W,height:H,data},{x,y,w,h}) {
    const bw=w*W,bh=h*H,cx=(x+w/2)*W,cy=(y+h/2)*H;
    const lineDepth=bw>bh*2.5 ? Math.min(bh*2,32) : 0;
    const depth=Math.max(10,Math.round(Math.max(bw*.2,bh*.32,lineDepth)));
    const left=Math.max(0,Math.floor(cx-bw/2-3*depth));
    const right=Math.min(W,Math.ceil(cx+bw/2+3*depth));
    if(bars(cy)) return true;
    if(bh>=depth*1.6) return false;
    // A padded text box may already touch the bars. For a tight box,
    // allow a gap smaller than the height of the text.
    const edge=(bh+depth)/2;
    const offset=edge+Math.min(depth*.4,bh*.75);
    return bars(cy+edge) || bars(cy-edge) || bars(cy+offset) || bars(cy-offset);

    function bars(center) {
      const top=Math.round(center-depth/2);
      if(top<0 || top+depth>=H) return false;
      let low=Infinity,high=-Infinity,direction=0;
      let first=0,last=0,count=0,min=Infinity,max=0;
      for(let col=left;col<right;col++){
        let dark=Infinity,light=-Infinity;
        for(let j=0;j<=4;j++){
          const i=4*((top+Math.round(j*depth/4))*W+col);
          const tone=data[i]+2*data[i+1]+data[i+2];
          dark=Math.min(dark,tone);
          light=Math.max(light,tone);
        }
        // All five samples must change by at least 18 luminance levels.
        // Relative contrast also works on dark, saturated paper.
        low=Math.min(low,light);
        high=Math.max(high,dark);
        if(direction!==1 && dark-low>=72) direction=1;
        else if(direction!==-1 && high-light>=72) direction=-1;
        else continue;
        low=light;
        high=dark;
        const gap=col-last;
        if(!count || gap>depth){
          first=col;
          count=1;
          min=Infinity;
          max=0;
        }else{
          count++;
          min=Math.min(min,gap);
          max=Math.max(max,gap);
        }
        last=col;
        // Require dense, unequal bar/space widths crossing the box centre.
        if(count>=10 && max>=min*1.6 && last-first<=depth*6 &&
           first<cx && last>cx && last-first>bw*.35) return true;
      }
      return false;
    }
  }

  function detect({width:W,height:H,data}) {
    const n=W*H, em=Math.max(4,Math.max(W,H)/130);
    if (!n || data.length<n*4) return [];
    const ink=new Uint8Array(n), queue=new Int32Array(n);
    const boxes=[];
    scan(false);
    scan(true);
    for (const box of boxes) if (supplemental(box)) box.supplemental=true;
    const pixels={width:W,height:H,data};
    return boxes.filter(box=>!barcodeLabel(pixels,box)).sort((a,b)=>a.y-b.y || a.x-b.x);

    // Keep only strong evidence when supplementing a model result. Snow,
    // jewellery and highlights often pass the general-purpose lettering scan.
    function supplemental({x,y,w,h}) {
      const l=Math.round(x*W),r=Math.round((x+w)*W);
      const t=Math.round(y*H),b=Math.round((y+h)*H);
      const area=(r-l)*(b-t);
      if (r-l<em*2 || b-t<em || area>em*em*200) return false;
      let light=0,dark=0,strokes=0,colourStrokes=0;
      for (let row=t;row<b;row++) {
        let black=false,colour=false,runs=0,coloured=0;
        for (let col=l;col<r;col++) {
          const i=4*(row*W+col);
          const lo=Math.min(data[i],data[i+1],data[i+2]);
          const hi=Math.max(data[i],data[i+1],data[i+2]);
          // A dominant channel separates bright coloured type from warm
          // highlights on metal and skin, which have two strong channels.
          const middle=data[i]+data[i+1]+data[i+2]-lo-hi;
          const inked=hi<100, saturated=hi>130 && middle*2<hi;
          if (lo>205) light++;
          if (inked) dark++;
          if (inked && !black) runs++;
          if (saturated && !colour) coloured++;
          black=inked;
          colour=saturated;
        }
        if (runs>=3) strokes++;
        if (coloured>=4) colourStrokes++;
      }
      // Short black words in a light balloon, or outlined coloured lettering
      // with repeated strokes across most of its height.
      return (light>area*.67 && dark>area*.045 && strokes>=(b-t)*.14) ||
        (dark>area*.12 && light>area*.035 && colourStrokes>(b-t)*.55);
    }

    // Reuse both page-sized buffers for light lettering on dark captions.
    function scan(inverse) {
      const letters=[];
      for(let p=0;p<n;p++){
        const i=p*4, tone=data[i]+data[i+1]*2+data[i+2];
        ink[p]=inverse ? tone>600 : tone<660;
      }
      // Flood fill ink (1 -> 2) first and then enclosed paper (0 -> 1).
      function components(value,accept){
        let end;
        function visit(p) {
          if(ink[p]===value) {ink[p]++;queue[end++]=p;}
        }
        for(let p=0;p<n;p++){
          if(ink[p]!==value) continue;
          let l=W,t=H,r=0,b=0;
          end=0;
          visit(p);
          for(let i=0;i<end;i++){
            const q=queue[i],x=q%W,y=(q/W)|0;
            l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
            if(x) visit(q-1);
            if(x<W-1) visit(q+1);
            if(y) visit(q-W);
            if(y<H-1) visit(q+W);
          }
          if(l && t && r<W-1 && b<H-1) accept(l,t,r,b,r-l+1,b-t+1,end);
        }
      }
      components(1,(l,t,r,b,w,h,end)=>{
        if(h<em*.4 || h>em*1.95 || w>em*7 || end<h) return;
        let strong=false,bright=false;
        for(let i=0;i<end && !(inverse ? bright : strong);i++){
          const g=data[queue[i]*4+1];
          if(inverse ? g>173 : g<130) strong=true;
          if(g>210) bright=true;
        }
        if(!strong) return;
        let paperPixels=0;
        for(let x=l;x<=r;x++){
          const above=data[((t-1)*W+x)*4+1],below=data[((b+1)*W+x)*4+1];
          if(inverse ? above<135 : above>200) paperPixels++;
          if(inverse ? below<135 : below>200) paperPixels++;
        }
        if(paperPixels>=w*1.25) letters.push({l,t,r,b,count:1,bright:Number(bright)});
      });
      function merge(a,c){
        a.l=Math.min(a.l,c.l); a.r=Math.max(a.r,c.r);
        a.t=Math.min(a.t,c.t); a.b=Math.max(a.b,c.b);
        a.count+=c.count;
        a.bright+=c.bright;
      }
      // Assemble horizontal words and lines before joining lines into blocks.
      if(letters.length>6000) return;
      const rows=[];
      for(const c of letters.sort((a,b)=>a.l-b.l)){
        const row=rows.findLast(a=>c.l-a.r<em*1.1 && Math.abs(c.b-a.b)<em*.4 &&
          Math.max(c.b,a.b)-Math.min(c.t,a.t)<em*1.9);
        if(row) merge(row,c);
        else rows.push(c);
      }
      // Fused words must have separated strokes across several scan lines.
      function lettered(row) {
        let striped=0,minInk=Infinity,maxInk=0,minRuns=Infinity,maxRuns=0;
        for(let y=row.t;y<=row.b;y++){
          let runs=0,pixels=0;
          for(let x=row.l;x<=row.r;x++){
            const i=y*W+x;
            if(ink[i]!==2) continue;
            pixels++;
            if(ink[i-1]!==2) runs++;
          }
          minInk=Math.min(minInk,pixels);
          maxInk=Math.max(maxInk,pixels);
          minRuns=Math.min(minRuns,runs);
          maxRuns=Math.max(maxRuns,runs);
          if(runs>=3) striped++;
        }
        // Uniform parallel hatching keeps the same stroke count and weight
        // even when the lines slope sideways across successive scan lines.
        return striped>=Math.max(2,(row.b-row.t+1)*.3) && (maxRuns>minRuns || maxInk>minInk+1);
      }
      function clearEdge(a,y,step) {
        const width=a.r-a.l+1;
        for(let i=0;i<em*.45;i++,y+=step){
          if(y<0 || y>=H) return true;
          let pixels=0;
          for(let x=a.l;x<=a.r;x++) if(ink[y*W+x]===2) pixels++;
          if(pixels<=width*.1) return true;
        }
        return false;
      }
      const blocks=[];
      for(const row of rows.sort((a,b)=>a.t-b.t)){
        if(row.count<2 && (row.r-row.l<em*1.3 || !lettered(row))) continue;
        const block=blocks.findLast(a=>row.t-a.b<em*.83 &&
          Math.min(a.r,row.r)-Math.max(a.l,row.l)>.32*Math.min(a.r-a.l,row.r-row.l));
        const strokes=row.r-row.l>=em*1.25 && lettered(row);
        if(block) {
          if(strokes && row.t>block.b) block.lines++;
          merge(block,row);
        } else blocks.push({...row,lines:Number(strokes)});
      }
      for(const a of blocks){
        const w=a.r-a.l+1,h=a.b-a.t+1;
        // Unframed lettering has space above and below the line. In dense
        // artwork the strokes usually continue into the adjacent shading.
        if(!a.lines) continue;
        if(a.lines===1 && (!clearEdge(a,a.t-1,-1) || !clearEdge(a,a.b+1,1))) continue;
        if(inverse && a.lines===2 && !clearEdge(a,a.t-1,-1) && !clearEdge(a,a.b+1,1)) continue;
        // A single row of metallic highlights can resemble white lettering.
        // Look for bright cores in several glyphs, not just one reflection.
        if(inverse && a.lines<2 && a.bright*2<a.count) continue;
        if(a.count<5 || w<em*3 || a.count*em*em<w*h*.18){
          // Fused lettering has fewer components per area. Require an
          // additional line of repeated strokes for larger blocks.
          if(w<em*1.8 || h<em*1.2 || h>em*12 || a.lines<(h>em*4 ? 3 : 2)) continue;
        }
        // Restore a short fused heading or last line next to a confirmed block.
        for(const word of rows){
          if(word.count!==1 || word.l<a.l || word.r>a.r ||
              word.r-word.l<em*1.35 || word.b-word.t<em*.55 ||
              Math.abs(word.l+word.r-a.l-a.r)>w*.45) continue;
          const gap=Math.max(a.t-word.b,word.t-a.b);
          if(gap>0 && gap-1<em*.65) merge(a,word);
        }
        const x=Math.max(0,a.l-em*1.25),y=Math.max(0,a.t-em);
        boxes.push({x:x/W,y:y/H,w:(Math.min(W,a.r+em*1.25)-x)/W,h:(Math.min(H,a.b+em)-y)/H});
      }
      // On low-resolution decodes whole lines can fuse together. Look for
      // repeated bands of lettering inside enclosed regions of either colour.
      components(0,(l,t,r,b,w,h,end)=>{
        if(w<em*2.2 || w>em*24 || h<em*1.2 || h>em*12 || end<w*h*.36 || end>w*h*.95) return;
        if(inverse && (w<em*2.8 || h<em*1.65)) return;
        let border=0;
        for(let x=l;x<=r;x++) border+=(ink[t*W+x]===1)+(ink[b*W+x]===1);
        for(let y=t;y<=b;y++) border+=(ink[y*W+l]===1)+(ink[y*W+r]===1);
        // A thin, antialiased caption frame may have only a few pixels
        // on its outermost edge. Check the four inset corners as well.
        const paper=queue.subarray(0,end);
        const framed=border>=1.6*(w+h) || (w>em*4 && h>em*2 && end>w*h*.55 &&
          [t+1,b-1].every(y=>paper.includes(y*W+l+1) && paper.includes(y*W+r-1)));
        const bands=[];
        let start=-1;
        for(let y=t;y<=b;y++){
          let left=l,right=r;
          while(left<right && ink[y*W+left]!==1) left++;
          while(right>left && ink[y*W+right]!==1) right--;
          let pixels=0;
          for(let x=left;x<right;x++) if(ink[y*W+x]===2) pixels++;
          if(pixels>=w*.08){
            if(start<0) start=y;
          } else if(start>=0){
            if(y-start>=em*.4 && y-start<=em*1.95) bands.push({l:l+1,r:r-1,t:start,b:y-1});
            start=-1;
          }
        }
        const inside=a=>Math.abs((a.x+a.w/2)*W-(l+r)/2)<w/2 &&
          Math.abs((a.y+a.h/2)*H-(t+b)/2)<(b-t+1)/2;
        if(!framed){
          if(w>em*12 || h>em*10) return;
          const tiny=!inverse && w<em*3.5 && h<em*3 && bands.length===2;
          const lines=rows.filter(row=>row.l>l && row.r<r && row.t>t && row.b<b &&
            row.r-row.l+1>=em*(tiny ? .7 : 1.15) && row.b-row.t+1>=em*(tiny ? .4 : .45) &&
            row.b-row.t<=em*1.45);
          // Overlapping balloons can put a fused word beside a confirmed
          // exchange. Require repeated strokes on both sides of the join.
          const joined=h<=em*4 && boxes.some(inside) &&
            lines.some(a=>a.r-a.l>=em*2 && lettered(a) && lines.some(c=>{
              const gap=Math.max(c.l-a.r,a.l-c.r);
              return gap>0 && gap<em*1.5 && c.t<=a.b && c.b>=a.t && lettered(c);
            }));
          const words=lines.filter(row=>Math.abs(row.l+row.r-l-r)<w*.32);
          const [first,second=first]=words;
          if(joined){
            t=Math.max(t,Math.min(...lines.map(row=>row.t))-em);
            b=Math.min(b,Math.max(...lines.map(row=>row.b))+em);
          } else if(words.length===1 && first.r-first.l+1>=w*.3 && first.t-t>=em*.4 &&
             b-first.b>=em*.4 && lettered(first)){
            t=Math.max(t,first.t-em);
            b=Math.min(b,first.b+em);
          } else if(words.length===2 && second.t>first.b && second.t-first.b<=em*.65 &&
              first.count+second.count>=3 &&
              Math.max(first.r-first.l,second.r-second.l)+1>=w*(tiny ? .35 : .45)){
            t=Math.max(t,first.t-em);
            b=Math.min(b,second.b+em);
          } else {
            if(bands.filter(lettered).length<2) return;
            // Without distinct words or a frame, require a clear background.
            // Shading and hatching can form striped islands inside artwork.
            let clear=0;
            for(const p of paper){
              const i=p*4;
              if(inverse ? data[i+1]<100 : Math.min(data[i],data[i+1],data[i+2])>210) clear++;
            }
            if(clear<end*.5) return;
          }
        } else if(!bands.some(lettered) || (bands.length===1 && h>=em*3.5)) return;
        const pad=framed ? em*.4 : 0;
        const x=Math.max(0,l-pad),y=Math.max(0,t-pad);
        for(let i=boxes.length-1;i>=0;i--) if(inside(boxes[i])) boxes.splice(i,1);
        boxes.push({x:x/W,y:y/H,w:(Math.min(W,r+1+pad)-x)/W,h:(Math.min(H,b+1+pad)-y)/H});
      });
    }
  }
  if(typeof module!=='undefined' && module.exports) module.exports={detect,letterHeight,barcodeLabel};
  else root.DialogueDetector={detect,letterHeight,barcodeLabel};
})(globalThis);
