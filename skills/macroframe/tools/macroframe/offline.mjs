import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {closeSync,linkSync,mkdtempSync,openSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {paths} from './project.mjs';

const contractFile='macroframe-contract.json';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const policy="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob:; base-uri 'none'; form-action 'none'";
const assetMap=/<script id="asset-map" type="application\/json">[\s\S]*?<\/script>/;

function writeBundle(fd,index,marker,project,root) {
  const write=text=>writeFileSync(fd,text);
  write(index.slice(0,marker.index).replace('<head>',
    '<head>\n  <meta http-equiv="Content-Security-Policy" content="'+policy+'">'));
  write('<template id="offline-assets">');
  const slots=new Map();
  const entries=paths(project).map(name=>{
    const bytes=readFileSync(join(root,name));
    const checksum=hash(bytes);
    if(name===contractFile){
      assert.equal(bytes.toString('utf8'),JSON.stringify(project,null,2)+'\n','Stale release contract — run build and verify again');
    }else{
      assert.equal(checksum,project.assets[name],'Stale release asset '+name+' — run build and verify again');
    }
    const type=name===contractFile || name.endsWith('/meta.json') ? 'application/json' :
      name.startsWith('layers/') ? 'image/png' : 'text/javascript';
    if(!slots.has(checksum)){
      slots.set(checksum,slots.size);
      write('<script type="application/octet-stream">'+bytes.toString('base64')+'</script>');
    }
    return [name,slots.get(checksum),type];
  });
  write(`</template>
  <script id="asset-map" type="application/json">${JSON.stringify(entries)}</script>
  <script>
    (() => {
      const map = document.getElementById('asset-map');
      const payload = document.getElementById('offline-assets');
      const urls = new Map();
      const assets = JSON.parse(map.textContent).map(([name, slot, type]) => {
        const key = slot + ':' + type;
        if (!urls.has(key)) {
          const encoded = payload.content.children[slot].textContent;
          const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) :
            Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
          urls.set(key, URL.createObjectURL(new Blob([bytes], {type})));
        }
        return [name, urls.get(key)];
      });
      map.textContent = JSON.stringify(Object.fromEntries(assets));
      payload.remove();
    })();
  </script>`);
  write(index.slice(marker.index+marker[0].length));
}

export function offline({project,root,out}) {
  const index=readFileSync(join(root,'index.html'),'utf8');
  const {digest,...release}=project;
  assert.equal(hash(index+JSON.stringify(release,null,2)+'\n'),digest,'Stale index.html — run build and verify again');
  const marker=assetMap.exec(index);
  assert(index.includes('<head>') && marker,'Missing offline player markers');

  // Complete the file before giving it the requested name. Linking it keeps
  // the destination exclusive even when two exports target the same path.
  const staging=mkdtempSync(join(dirname(out),'.macroframe-offline-'));
  const file=join(staging,'release.html');
  try {
    const fd=openSync(file,'wx');
    try {
      try {
        writeBundle(fd,index,marker,project,root);
      } finally {
        closeSync(fd);
      }
      linkSync(file,out);
    } finally {
      unlinkSync(file);
    }
  } finally {
    rmdirSync(staging);
  }
  console.log('Packed standalone release',out);
}
