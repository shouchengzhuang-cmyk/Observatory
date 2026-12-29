import {readFile, writeFile, readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
const {version}=JSON.parse(await readFile('package.json','utf8'))
const files={}
for(const name of ['index.html','mark.svg',...(await readdir('dist/assets')).map(n=>'assets/'+n)]){
  files[name]=createHash('sha256').update(await readFile('dist/'+name)).digest('hex')
}
await writeFile('dist/observatory.json',JSON.stringify({version,api:'mini.observatory/v1',files},null,2)+'\n')
