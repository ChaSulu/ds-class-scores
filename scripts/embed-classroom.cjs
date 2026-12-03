const fs = require('node:fs');
const path = require('node:path');

// Only published templates and scripts belong in the server-side renderer.
const names = ['teacher.html','teacher.js','teacher.css','admin.html','admin.js','admin.css',
  'managed-identity.js','managed.js','oop-runner.js','oop-judge.js','原程序设计练习.html'];
const files = Object.fromEntries(names.map(name => [name, fs.readFileSync(path.join(process.argv[2],name),'utf8')]));
fs.writeFileSync(path.join(__dirname,'..','dual','embedded-assets.mjs'),'export default '+JSON.stringify(files)+';\n');
