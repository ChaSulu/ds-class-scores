const {createHash}=require('node:crypto');
const {writeFileSync}=require('node:fs');
const path=require('node:path');

const room='e55d513fba951cf0289097adc3f941c2c760cfd4cfc8dc7b9bc31faf3a4e44a3';
const token=process.env.DUAL_CLASS_ROOM_TOKEN;
if(!/^[a-f0-9]{64}$/.test(token||'')||createHash('sha256').update(token).digest('hex')!==room) {
  throw Error('Configure the existing class room credential before deploying.');
}
const file=path.join(__dirname,'..','migrations','2002_dual_room_bootstrap.sql');
writeFileSync(file,`INSERT OR IGNORE INTO dual_room_tokens(room,token) VALUES ('${room}','${token}');\n`,{mode:0o600});
