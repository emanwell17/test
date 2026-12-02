import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {dataRoot} from './runtime-config.mjs';
import {fixtureIdentity} from '../shared/admin-catalog.js';
const file=join(dataRoot,'admin-settings.json');
const empty=()=>({leagues:[],matches:[],streams:{},leagueOrder:{},streamOrder:{},revision:0});
let queue=Promise.resolve();
async function readSettings(){
  try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return empty();throw error;}
}
export function createSettingsCache(load,{now=Date.now,ttl=1000}={}){
 let cached,until=0,pending,generation=0;
 return {
  read(){
   if(cached&&until>now())return Promise.resolve(cached);
   if(pending)return pending;
   const version=generation;
   const job=Promise.resolve().then(load).then(value=>{
    if(version===generation){cached=value;until=now()+ttl;}
    return cached;
   }).finally(()=>{if(pending===job)pending=null;});pending=job;return job;
  },
  set(value){generation++;cached=value;until=now()+ttl;},
 };
}
const settingsCache=createSettingsCache(readSettings);
export function adminSettings(){return settingsCache.read();}
export function publicSettings(settings){return {leagues:settings.leagues,matches:settings.matches,leagueOrder:settings.leagueOrder||{},revision:settings.revision};}
export function updateAdminSettings(change){
  const job=queue.then(async()=>{
    const settings=await readSettings();await change(settings);settings.revision++;
    await mkdir(dataRoot,{recursive:true});await writeFile(file+'.tmp',JSON.stringify(settings));await rename(file+'.tmp',file);
    settingsCache.set(settings);
    return settings;
  });
  queue=job.catch(()=>{});return job;
}
export function fixtureDisabled(fixture,settings){
  return settings.matches.some(record=>!record.enabled&&fixtureIdentity(record)===fixtureIdentity(fixture)) ||
    settings.leagues.some(rule=>!rule.enabled&&rule.sport===fixture.sport&&rule.name.toLowerCase()===String(fixture.competition||'').toLowerCase()&&(!rule.country||rule.country.toLowerCase().split('|').includes(String(fixture.country||fixture._country||'').trim().toLowerCase())));
}
