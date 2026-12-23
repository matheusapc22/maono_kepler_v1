import test from 'node:test';
import assert from 'node:assert/strict';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import { viewportArea } from '../src/pages/Kepler/components/maono-map-shell/viewport-area.ts';
const camera={longitude:-37.08,latitude:-10.96,width:1376,height:900,bearing:0,pitch:0,zoom:11};

test('viewport returns closed, correctly ordered corners of the complete canvas',()=>{
  const area=viewportArea(camera);
  assert.equal(area.mode,'viewport');
  assert.equal(area.geometry.type,'Polygon');
  const [a,b,c,d,e]=area.geometry.coordinates[0];
  assert.deepEqual(a,e);assert.equal(a[0],b[0]);assert.equal(b[1],c[1]);
  assert(a[0]<c[0]&&a[1]>c[1]&&d[0]===c[0]);
  for(const delta of [{width:1000},{zoom:12},{latitude:-10.8}])assert.notDeepEqual(viewportArea({...camera,...delta}),area);
});

test('rotated and inclined viewport round-trips each corner to screen pixels',()=>{
  const v={...camera,bearing:33,pitch:42};
  const map=new WebMercatorViewport(v),ring=viewportArea(v).geometry.coordinates[0];
  [[0,0],[0,v.height],[v.width,v.height],[v.width,0]].forEach(([x,y],i)=>{
    const [x1,y1]=map.project(ring[i]);assert(Math.hypot(x-x1,y-y1)<.001);
  });
});

test('unavailable, collapsed, unprojectable or out-of-bounds views cannot replace a valid area',()=>{
  assert.equal(viewportArea(null),null);
  for(const invalid of [{zoom:0},{longitude:179.99},{width:0},{height:0},{zoom:NaN},{pitch:90},{zoom:60}]){
    assert.equal(viewportArea({...camera,...invalid}),null);
  }
});
