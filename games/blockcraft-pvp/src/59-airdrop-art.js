// Blockcraft PvP · 空投美术稿。无贴图，色块烘进顶点。传入项目现有的 THREE 即可。
// 箱子原点是底面中心。装备沿 -X，+Y 向上。parts() 提供同源的 GLB 导出数据。
const AirdropArt = (() => {
  const pi = Math.PI, sides = [-1, 1];
  const ink = 0x11151e, black = 0x080b10, iron = 0x2d3642, nickel = 0x535f6c;
  const bronze = 0x9d5416, gold = 0xf8a629, gilt = 0xffd56c, sun = 0xfff8b2;
  const red = 0xc82518, ember = 0xff4616, heat = 0xff9525;
  const launcher=Object.freeze({height:.89,rear:.55,front:-1.54,mouth:-1.98});
  const linear = n => (n /= 255) <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;

  function parts(id,seated=false) {
    const sets = new Map();
    let turn = 0, layer = 'shell';
    function face(points, color) {
      if (!sets.has(layer)) sets.set(layer, {name:layer, position:[], normal:[], color:[], index:[]});
      const g = sets.get(layer), base = g.position.length/3;
      const [a,b,c] = points;
      const [x,y,z] = b.map((v,i) => v-a[i]), [u,v,w] = c.map((n,i) => n-a[i]);
      const nx=y*w-z*v, ny=z*u-x*w, nz=x*v-y*u, len=Math.hypot(nx,ny,nz);
      if (len < 1e-9) return;
      const rgb = [linear(color>>16),linear(color>>8&255),linear(color&255)];
      for (const p of points) {
        g.position.push(...p); g.normal.push(nx/len,ny/len,nz/len); g.color.push(...rgb);
      }
      for(let i=2;i<points.length;i++) g.index.push(base,base+i-1,base+i);
    }
    // A clipped rectangle extruded along local Z, or along X for the faceted light rings.
    function block(color,x,y,z,width,height,depth,cut=0,rz=0,axial=false,rx=0) {
      const a=(axial?height:width)/2,b=(axial?depth:height)/2,c=(axial?width:depth)/2;
      const k=Math.min(cut,a*.96,b*.96), cs=Math.cos(rz),sn=Math.sin(rz);
      const ct=Math.cos(turn),st=Math.sin(turn),cr=Math.cos(rx),sr=Math.sin(rx);
      const rim=k ? [[-a+k,-b],[a-k,-b],[a,-b+k],[a,b-k],[a-k,b],[-a+k,b],[-a,b-k],[-a,-b+k]]
        : [[-a,-b],[a,-b],[a,b],[-a,b]];
      function loop(sign) {
        return rim.map(([u,v]) => {
          const dx=axial?sign*c:u, dy=axial?u:v, dz=axial?v:sign*c;
          const px=dx*cs-dy*sn+x, py=dx*sn+dy*cs, pz=dz*cr+py*sr+z;
          return [px*ct+pz*st, py*cr-dz*sr+y, pz*ct-px*st];
        });
      }
      const front=loop(1),back=loop(-1);
      face(front,color); face([...back].reverse(),color);
      for(let i=0;i<rim.length;i++){
        const j=(i+1)%rim.length;
        face([back[i],back[j],front[j],front[i]],color);
      }
    }
    const ring=(c,x,y,w,h,d=h,k=.28)=>block(c,x,y,0,w,h,d,Math.min(h,d)*k,0,true);
    const lit=(...args)=>{const base=layer;layer=base==='wheel'?'flow':'light';block(...args);layer=base};
    const star=(x,y,z,s)=>{
      block(ink,x,y,z,s,s,.016,0,pi/4);
      lit(gilt,x,y,z+Math.sign(z)*.012,s*.7,s*.7,.012,0,pi/4);
      block(bronze,x,y,z+Math.sign(z)*.021,s*.34,s*.34,.01,0,pi/4);
      lit(sun,x,y,z+Math.sign(z)*.028,s*.15,s*.15,.01);
    };

    if (id === 'crate') {
      const orange=0xe87a13, shell=0xffac21, light=0xffcb4d, white=0xfff4ce;
      block(ink,0,1,0,1.79,1.94,1.79);
      block(iron,0,1.79,0,1.87,.32,1.87);
      block(iron,0,.15,0,1.89,.25,1.89);
      for (const i of sides) for (const j of sides) {
        block(iron,i*.852,1,j*.852,.21,1.83,.21);
        for(const h of [.18,1.81]) block(ink,i*.806,h,j*.806,.366,.36,.366);
        block(nickel,i*.82,1.971,j*.82,.32,.058,.32);
      }
      for(let i=0;i<4;i++){
        turn=i*pi/2;
        block(orange,0,.925,.883,1.63,1.25,.084,.07);
        block(shell,0,.945,.915,1.53,1.16,.048,.056);
        block(iron,0,.909,.942,1.03,.95,.035,.118);
        block(ink,0,.91,.958,.956,.868,.024,.109);
        block(0x232a32,0,.93,.973,.82,.748,.016,.074);
        block(orange,0,1.76,.94,1.26,.32,.044,.042);
        block(light,0,1.806,.96,1.24,.204,.03,.022);
        block(black,0,1.524,.936,1.52,.118,.045);
        lit(0xffc13d,0,1.527,.962,1.34,.038,.016);
        block(black,0,.254,.952,1.2,.18,.025,.03);
        for (const s of sides) {
          block(ink,.618*s,.941,.941,.149,1.39,.076);
          block(iron,.618*s,.85,.977,.09,1.01,.022);
          block(iron,.618*s,1.644,.973,.221,.42,.045,.034);
          block(nickel,.618*s,1.663,.992,.11,.177,.014,.014);
          block(orange,.834*s,.973,.952,.171,1.198,.052,.028);
          block(light,.834*s,1.015,.981,.171,1.034,.026,.018);
          for(const h of [.185,1.815]) {
            block(iron,.817*s,h,.976,.309,.262,.036,.036);
            block(nickel,.817*s,h,.993,.118,.104,.010,.016);
            block(ink,.817*s,h,.998,.052,.054,.004);
          }
          for(const h of [.535,1.424]) block(0xffe093,.833*s,h,.996,.148,.052,.008);
          block(ink,.5*s,1.958,.333,.118,.078,.588);
          block(shell,.483*s,1.993,.067,.064,.014,.174);
          block(black,.329*s,1.801,.981,.26,.054,.018);
          lit(white,.329*s,1.805,.992,.184,.027,.012);
        }
        // The same stepped chevrons on all four panels keep the reward anonymous.
        for (const row of [0,1]) {
          for(let m=-3;m<=3;m++) {
            const draw = row===0 ? block : lit;
            draw(row===0?white:light,m*.086,.955-row*.223+Math.abs(m)*.057,.99,.086,.133,.018);
          }
        }
        for(let n=-3;n<=3;n++) block(n===0?light:nickel,n*.098,.252,.978,.057,.072,.024,0,-.38);
        block(iron,0,.103,.96,.879,.087,.036,.016);
        block(black,0,1.787,.982,.237,.165,.026,.022);
        lit(white,0,1.799,.996,.126,.047,.008);
      }
      turn=0;
      block(ink,0,1.955,0,.702,.066,.702);
      block(orange,0,1.986,0,.562,.02,.562);
      block(black,0,1.996,0,.339,.004,.339);
      for (const n of [-1,0,1]) lit(sun,n*.084,1.999,0,.042,.002,.234);
    } else if (id === 'tianfa') {
      // Long, open negative spaces, a split gold spine and a sun-prism.
      ring(black,-.91,.08,2.72,.18,.2);
      ring(iron,-1.952,.08,.67,.254,.265);
      ring(gold,-2.238,.08,.116,.32,.34);
      ring(ink,-2.345,.08,.119,.326,.355);
      ring(bronze,-2.408,.08,.023,.212);
      ring(black,-2.426,.08,.025,.163);
      ring(gilt,-1.692,.08,.052,.27,.289);
      ring(gold,-1.31,.08,.075,.229,.235);
      ring(iron,-.47,.032,1.466,.358,.361,.18);
      ring(ink,.42,.035,1.219,.509,.407,.17);
      ring(iron,.383,.258,1.331,.19,.302,.1);
      ring(ink,.025,.39,.46,.166,.182,.13);
      ring(ink,.535,.39,.159,.164,.182,.13);
      ring(iron,.257,.576,1.143,.28,.274);
      for (const [x,c,w,d] of [[-.393,ink,.438,.43],[-.625,gold,.095,.464],[-.687,black,.042,.418],[-.715,0x735029,.016,.352],[-.73,0xffd954,.027,.236],[.618,gold,.058,.31],[.83,ink,.386,.363],[.993,gold,.058,.403],[1.08,iron,.123,.427],[1.153,black,.056,.365],[1.193,0x704522,.035,.31],[1.215,0x221923,.021,.244]]) ring(c,x,.582,w,d);
      for (const [x,d] of [[-.209,.409],[.7,.342]]) ring(bronze,x,.58,.038,d);
      block(ink,.193,.761,0,.209,.111,.216,.01);
      block(gilt,.193,.822,0,.186,.026,.193);
      block(ink,.64,-.31,0,.248,.562,.244,.04,.257);
      block(gold,.7,-.578,0,.302,.082,.269,.016,.257);
      block(iron,-.105,-.313,0,.369,.436,.273,.055,-.14);
      block(bronze,-.141,-.494,0,.373,.095,.293,.014,-.14);
      block(ink,1.542,.076,0,1.26,.247,.25,.079);
      block(iron,1.724,.141,0,1.06,.288,.317,.084);
      block(black,2.092,-.034,0,.358,.527,.344,.063,-.15);
      block(gold,2.233,-.032,0,.095,.528,.376,.027,-.15);
      block(ink,2.33,-.017,0,.136,.602,.394,.027,-.15);
      for(const s of sides) {
        block(ink,-.747,.138,.178*s,1.348,.19,.067,.049);
        block(gold,-.74,.185,.215*s,1.294,.091,.024,.024);
        lit(sun,-.96,.185,.229*s,.783,.022,.012);
        block(gold,-.706,-.102,.187*s,1.021,.064,.049,.019);
        block(iron,-.202,.044,.21*s,.576,.309,.048,.063);
        block(ink,.43,.055,.212*s,.948,.36,.066,.049);
        block(gold,.846,.121,.243*s,.42,.193,.042,.031);
        block(gilt,.402,.241,.245*s,.591,.052,.026,.013);
        for (let n=0;n<4;n++) {
          block(n===3?gilt:ink,-1.104+n*.136,.002,.218*s,.064,.131,.06,.008,-.398);
          lit(n===3?sun:gilt,.495+n*.068,-.054,.259*s,.029,.085,.016,0,-.43);
        }
        block(gold,.159,.024,.265*s,.365,.365,.063,.014,pi/4);
        star(.159,.024,.303*s,.264);
        block(gold,1.369,.113,.164*s,.637,.071,.045,.016);
        block(bronze,1.829,.051,.173*s,.466,.072,.045,.015,-.25);
        block(gilt,-1.979,.143,.13*s,.333,.04,.026);
        block(gold,-.384,.645,.212*s,.208,.081,.026,.011);
        lit(sun,-.397,.646,.23*s,.124,.027,.013);
        block(gold,.4,.582,.137*s,.264,.043,.033);
        lit(gilt,.836,.577,.177*s,.158,.027,.022);
        block(gold,-.124,-.327,.145*s,.054,.185,.025,0,-.14);
      }
      // Faceted highlights in the recessed amber pupil.
      lit(gilt,1.23,.63,-.038,.012,.032,.092,0,0,true,-.31);
      lit(sun,1.232,.592,.005,.014,.02,.026);
    } else if(id === 'rpg') {
      // Centreline ladder and blade. Only the loaded round moves on reload.
      const shell=0x474c62,edge=0x818aa1,plum=0x563293,violet=0x9156e5;
      const line=0xbb87ff,core=0xfff4ff,brass=0xe4b672,titanium=0xbcc6d5;
      const {height:H,rear:R,front:F,mouth:M}=launcher;
      function taper(a,b,ra,rb,color,accent=color){
        const loop=(x,r)=>[[-.42,-1],[.42,-1],[1,-.42],[1,.42],[.42,1],[-.42,1],[-1,.42],[-1,-.42]]
          .map(([y,z])=>[x,y*r,z*r]);
        const front=loop(a,ra),back=loop(b,rb);
        for(let i=0;i<8;i++){
          const j=(i+1)%8;
          face([front[i],front[j],back[j],back[i]],i%2?accent:color);
        }
      }
      // Armoured barrel, forward collar, and a flared exhaust bell.
      ring(iron,-.03,0,3.78,.61);
      ring(ink,M+.22,0,.44,.77);
      ring(edge,M+.08,0,.105,.78);
      ring(plum,M+.19,0,.085,.79);
      ring(shell,-1.45,0,.31,.73);
      ring(ink,-.39,0,1.66,.72);
      for(const x of [-1.23,-1.03,.21,.51,.81]){
        ring(black,x,0,.14,.835);
        ring(nickel,x,0,.084,.853);
      }
      taper(.84,1.08,.39,.46,plum,shell);
      ring(ink,1.64,0,1.14,.925);
      ring(shell,1.65,0,1.07,.942);
      block(ink,1.57,.475,0,.74,.037,.225,.011);
      block(iron,1.57,.497,0,.673,.019,.17,.008);
      for(const s of sides)lit(violet,1.66,.512,s*.082,.37,.014,.014);
      for(const x of [1.14,1.99,2.16]){
        ring(ink,x,0,.13,.995);
        ring(nickel,x,0,.06,1.01);
      }
      taper(2.21,2.52,.455,.57,iron,nickel);
      ring(black,2.53,0,.16,1.17);
      ring(edge,2.58,0,.051,1.2);
      ring(iron,2.625,0,.054,1.03);
      ring(black,2.656,0,.021,.85);
      for(const s of sides){
        block(shell,-.42,0,s*.349,1.06,.35,.055,.05);
        block(black,-.40,.025,s*.383,.88,.192,.02,.03);
        for(const y of [-.086,.118])lit(violet,-.39,y,s*.396,.84,.02,.02);
        for(let i=0;i<3;i++)lit(i===0?core:line,-.67+i*.17,.02,s*.399,.08,.14,.022,0,-.37);
        block(brass,-.12,.028,s*.397,.1,.09,.026,.016);
        block(plum,1.57,.012,s*.465,.692,.337,.052,.038);
        block(black,1.6,0,s*.497,.57,.21,.038,.021);
        for(let i=0;i<3;i++)lit(i===2?core:line,1.4+i*.158,0,s*.524,.065,.167,.019,0,-.52);
        const diagonal=-s*pi/4;
        block(ink,1.58,.346,s*.346,.736,.283,.043,.014,0,false,diagonal);
        block(plum,1.58,.363,s*.363,.68,.193,.012,.005,0,false,diagonal);
        lit(violet,1.57,.372,s*.372,.594,.065,.016,0,0,false,diagonal);
        lit(core,1.422,.381,s*.381,.216,.027,.013,0,0,false,diagonal);
        block(edge,1.104,.376,s*.376,.17,.24,.042,.016,0,false,diagonal);
        block(black,1.104,.394,s*.394,.096,.096,.018,.025,0,false,diagonal);
        block(brass,1.104,.402,s*.402,.053,.053,.018,.012,0,false,diagonal);
        block(ink,.46,-.284,s*.187,.54,.235,.13,.047);
        block(nickel,.432,-.284,s*.257,.296,.117,.03,.032);
      }
      block(iron,.52,-.52,0,.264,.51,.231,.045,.14);
      block(black,.57,-.785,0,.3,.08,.25,.02);
      block(ink,-.84,-.397,0,.67,.147,.36,.036);
      block(iron,-.84,-.52,0,.465,.158,.27,.052);
      for(const x of [-.99,-.87,-.75])block(ink,x,-.55,0,.058,.151,.294,.025);
      // Saddle mount on top of the tube, with matching adjustment wheels.
      block(ink,R,.409,0,.56,.14,.367,.028);
      block(nickel,R,.47,0,.435,.09,.436,.016);
      block(black,R,.546,0,.273,.155,.397,.03);
      block(shell,R+.169,.548,0,.058,.115,.385,.025,0,true);
      block(ink,R+.201,.548,0,.034,.088,.265,.018,0,true);
      block(brass,R+.222,.548,0,.012,.023,.111,.004,0,true);
      for(const s of sides){
        block(ink,R,.536,s*.19,.18,.172,.12,.04);
        block(edge,R,.536,s*.25,.153,.149,.033,.039);
        block(brass,R,.536,s*.276,.084,.081,.021,.015);
      }
      block(iron,R,.667,0,.145,.241,.181,.022,0,true);
      for(let n=0;n<3;n++)block(nickel,R+.078,.61+n*.04,0,.05,.019,.172,.005,0,true);
      block(ink,R,H-.136,0,.11,.223,.273,.032,0,true);
      block(shell,R+.061,H-.131,0,.023,.151,.204,.019,0,true);
      block(black,R+.078,H-.122,0,.017,.103,.172,.012,0,true);
      block(brass,R+.094,H-.12,0,.015,.071,.071,.007,0,true,pi/4);
      block(plum,R+.106,H-.12,0,.012,.046,.046,.005,0,true,pi/4);
      lit(line,R+.114,H-.12,0,.009,.024,.024,0,0,true,pi/4);
      for(const s of sides){
        block(ink,R,H+.083,s*.129,.067,.314,.031,0,0,true);
        block(edge,R+.035,H+.106,s*.137,.008,.249,.01,0,0,true);
        block(ink,R,H+.245,s*.107,.068,.032,.081,0,0,true,s*.77);
        block(black,R+.015,H-.044,s*.088,.113,.088,.105,.012,0,true);
        lit(line,R+.074,H-.014,s*.083,.008,.014,.056,0,0,true);
        for(let n=0;n<3;n++)block(titanium,R+.037,H+.048+n*.055,s*.126,.01,.006,.025,0,0,true);
      }
      block(ink,R,H+.27,0,.068,.033,.168,.006,0,true);
      block(nickel,R+.034,H+.282,0,.009,.007,.142,0,0,true);
      // The visible point on the front post coincides with the camera ray.
      block(iron,F,.379,0,.239,.148,.248,.028);
      block(black,F,.586,0,.129,.408,.126,.019);
      block(nickel,F+.065,.583,0,.023,.227,.085,.009);
      block(iron,F,H-.118,0,.107,.094,.169,.014,0,true);
      for(const s of sides){
        block(ink,F,H-.032,s*.084,.071,.129,.019,0,0,true);
        block(ink,F,H+.05,s*.068,.071,.019,.061,0,0,true,s*.785);
      }
      block(ink,F,H+.069,0,.071,.018,.107,0,0,true);
      block(black,F,H-.05,0,.066,.098,.034,0,0,true);
      lit(core,F+.038,H,0,.014,.025,.025,0,0,true,pi/4);
      lit(violet,F+.038,H-.037,0,.011,.038,.013,0,0,true);
      // Oversized, faceted spearhead. The luminous seams move with the shell.
      layer=seated?'shell':'round';
      ring(nickel,-1.99,0,1.39,.267);
      ring(iron,-1.424,0,.125,.273);
      ring(edge,-1.34,0,.042,.273);
      ring(ink,-1.302,0,.038,.251);
      ring(edge,-2.25,0,.36,.357);
      ring(brass,-2.205,0,.072,.378);
      ring(ink,-2.483,0,.18,.465);
      taper(-3.12,-2.54,.579,.222,plum,violet);
      ring(ink,-3.108,0,.137,1.189);
      ring(edge,-3.158,0,.06,1.208);
      ring(plum,-3.33,0,.342,1.15);
      ring(ink,-3.526,0,.132,1.187);
      taper(-5.28,-3.587,.101,.576,plum,shell);
      ring(ink,-5.31,0,.096,.237);
      ring(brass,-5.43,0,.169,.166);
      for(const s of sides){
        block(ink,-3.338,0,s*.583,.135,.337,.027,.012);
        block(brass,-3.338,.004,s*.6,.094,.182,.013,.004);
        block(plum,-2.826,.03,s*.412,.346,.281,.031);
        block(edge,-2.807,0,s*.402,.019,.125,.125,.003,0,true);
      }
      layer=seated?'light':'charge';
      ring(line,-2.362,0,.044,.374);
      ring(line,-3.241,0,.087,1.174);
      ring(core,-3.262,0,.023,1.18);
      ring(violet,-3.468,0,.058,1.179);
      ring(core,-5.532,0,.043,.13);
      for(const s of sides){
        block(violet,-4.308,s*.381,0,1.387,.024,.117,0,s*.274);
        block(core,-3.893,s*.502,0,.464,.023,.053,0,s*.274);
        block(line,-2.839,.409*s,0,.537,.034,.105,0,-s*.50);
        block(core,-2.964,.483*s,0,.185,.033,.051,0,-s*.50);
      }
      layer='shell';
    } else if(id === 'jufeng') {
      // Six revolving fins around a lava core. The wheel and its veins share one pivot.
      layer='wheel';
      ring(black,-1.225,0,1.623,.527);
      for(let i=0;i<6;i++){
        const r=i*pi/3;
        const stem=(c,x,y,w,h,d,emit=false)=>{
          (emit?lit:block)(c,x,y*Math.cos(r),y*Math.sin(r),w,h,d,.028,0,true,r);
        };
        stem(0x621916,-1.317,.307,1.622,.169,.226);
        stem(iron,-1.247,.325,1.502,.159,.204);
        stem(black,-1.522,.311,1.174,.201,.165);
        stem(ember,-1.378,.417,1.226,.038,.077,true);
        stem(heat,-1.682,.437,.35,.02,.045,true);
        stem(red,-2.059,.317,.145,.222,.203);
        stem(ink,-2.177,.317,.129,.188,.177);
        stem(heat,-2.248,.317,.034,.098,.107,true);
      }
      for (const [x,c,w,d] of [[-2.007,ink,.149,.993],[-1.908,red,.063,.965],[-1.82,nickel,.076,.956],[-.979,ink,.196,1.002],[-.874,ember,.055,1.003],[-.819,red,.051,.98],[-.778,ink,.056,.971],[-2.173,iron,.203,.301],[-2.296,red,.056,.247]]) ring(c,x,0,w,d);
      layer='shell';
      ring(black,.031,0,1.355,.958,1.008,.226);
      ring(iron,-.509,0,.26,1.065,1.062,.234);
      ring(red,-.325,0,.119,1.044,1.075,.221);
      ring(iron,.535,0,.645,.861,.905,.15);
      ring(ink,.982,.084,.486,.631,.652,.16);
      ring(red,1.235,.082,.102,.623,.659,.167);
      ring(iron,1.501,.104,.511,.498,.499,.202);
      ring(black,1.771,.061,.192,.66,.548,.211);
      block(ink,.129,-.525,0,.848,.494,.666,.07,-.132);
      block(red,.083,-.742,0,.917,.134,.692,.041,-.132);
      block(iron,1.037,-.45,0,.26,.664,.317,.045,.25);
      block(black,1.113,-.698,0,.364,.193,.371,.042,.25);
      block(ink,.199,.702,0,1.078,.115,.256,.045);
      for(const s of sides) {
        lit(ember,.201,.754,s*.089,.866,.024,.032);
        lit(heat,.564,.754,s*.089,.152,.033,.032);
        lit(ember,-.152,.413,s*.36,.257,.035,.097,.014,-.2);
      }
      for(const s of sides){
        block(ink,.198+.438*s,.55,0,.182,.353,.257,.027);
        block(red,.206+.438*s,.619,0,.202,.062,.276,.011);
        block(black,.179,.011,.493*s,.94,.699,.098,.096);
        block(0x731615,.219,.01,.542*s,.839,.514,.034,.087);
        for(let i=0;i<5;i++) {
          const x=-.096+i*.15;
          block(ink,x,.002,.569*s,.134,.542,.058,.024,-.254);
          lit(i<3?ember:heat,x,.036,.604*s,.071,.34-i*.031,.026,.012,-.254);
          lit(sun,x+.025,.135,.622*s,.037,.066,.011,0,-.254);
        }
        block(iron,.213,.316,.554*s,.931,.204,.138,.031);
        block(red,.041,.354,.628*s,.551,.078,.046,.022);
        block(red,.288,-.302,.564*s,.803,.136,.164,.034);
        block(ink,.923,.074,.353*s,.473,.526,.144,.088);
        block(red,.924,.078,.443*s,.287,.287,.066,.01,pi/4);
        block(black,.924,.078,.483*s,.198,.198,.045,0,pi/4);
        lit(heat,.924,.078,.511*s,.106,.106,.019,0,pi/4);
        block(ink,-.458,.005,.549*s,.238,.606,.132,.055);
        lit(ember,-.47,.035,.622*s,.096,.29,.021,.02);
        block(0x681914,1.521,.099,.256*s,.393,.294,.056,.035);
        lit(ember,1.515,.146,.297*s,.262,.049,.029);
        for(let j=0;j<3;j++) block(ink,1.369+j*.11,.069,.298*s,.056,.237,.049,.009,-.26);
        for(let j=0;j<4;j++) block(iron,-.21+j*.19,-.563,.351*s,.111,.236,.062,.012,-.129);
      }
      for(let i=0;i<5;i++) {
        block(ink,.31+i*.151,.427,0,.098,.121,.62,.026);
        lit(ember,.314+i*.151,.493,0,.052,.023,.361);
      }
    } else throw new RangeError(id);
    return Array.from(sets.values());
  }

  function make(T,id,seated=false) {
    const root=new T.Group();
    root.name=id;
    for(const data of parts(id,seated)) {
      const g=new T.BufferGeometry();
      for(const key of ['position','normal','color']) g.setAttribute(key,new T.Float32BufferAttribute(data[key],3));
      g.setIndex(data.index);
      const Mat=(data.name==='light'||data.name==='flow'||data.name==='charge')?T.MeshBasicMaterial:T.MeshLambertMaterial;
      const mesh=new T.Mesh(g,new Mat({vertexColors:true}));
      mesh.name=data.name;root.add(mesh);
    }
    return root;
  }
  function animate(root,seconds,power=0) {
    const t=seconds, r=Math.min(1,Math.max(0,power));
    for(const m of root.children) {
      if (m.name==='wheel'||m.name==='flow') m.rotation.x=t;
      if (m.name==='flow'||m.name==='light') {
        const lava=root.name==='jufeng';
        const n=lava ? .57+.67*r+.062*Math.sin(t*2.4) : .96+.14*Math.sin(t*3);
        m.material.color.setRGB(n,lava?n*(.41+r*2.5):n,n);
      }
    }
  }
  return {parts,make,animate,launcher};
})();
if(typeof module==='object' && module.exports) module.exports=AirdropArt;
