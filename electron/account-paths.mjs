import {createHash} from 'node:crypto';

/** Shared candidate-owned profile identity; never accepts an arbitrary path. */
export function dolaProfileSegment(id){
 if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw new Error('账号标识无效。');
 return'owb-dola-'+id.slice(0,48)+'-'+createHash('sha256').update(id).digest('hex').slice(0,12);
}
