import {passwordHash} from './admin-auth.mjs';
const parts=[];let size=0;for await(const part of process.stdin){size+=part.length;if(size>1000){console.error('Senha muito longa.');process.exit(1)}parts.push(part)}try{const password=Buffer.concat(parts).toString('utf8').replace(/\r?\n$/,'');console.log(await passwordHash(password))}catch(e){console.error(e.message);process.exitCode=1}
