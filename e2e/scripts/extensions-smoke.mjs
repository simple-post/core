// Local host bridge: exercises production widget bundles without database or social writes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { chromium, expect } from "@playwright/test";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scheduler");
const manifest = await readFile(path.join(root, "lib/mcp/ui/widget-assets.ts"), "utf8");
const assets = runInNewContext(`(${manifest.split("= ")[1].split(" as const")[0]})`);
const account = (platform) => ({
  accountId: platform,
  platform,
  displayName: `Test ${platform}`,
  username: platform === "threads" ? "wildflowerstudio" : "simplepost",
  profilePicture: null,
  trialAllowance: { limit: 10, remaining: 10, used: 0, expiresAt: "2026-10-06T00:00:00Z" },
  credentialStatus:
    platform === "x"
      ? {
          state: "reauth_required",
          severity: "error",
          label: "Reconnect",
          message: "Reconnect this account before posting.",
          action: "reconnect",
        }
      : { severity: "ok", label: "Connected", message: "Connected", action: "none" },
});
const workspace = {
  kind: "workspace",
  preferences: {
    timeZone: "Europe/Berlin",
    timeZoneConfirmed: true,
    calendarView: "day",
    defaultAccountIds: ["x", "linkedin"],
  },
  accounts: [
    "x",
    "linkedin",
    "bluesky",
    "instagram",
    "facebook",
    "threads",
    "youtube",
    "tiktok",
    "pinterest",
    "telegram",
    "forem",
  ].map(account),
  accountsUrl: "https://app.simplepost.social/accounts?onboarding=connect",
  canWrite: true,
  canValidate: true,
  imageFittingEnabled: false,
  features: [],
  posts: { status: "drafts", posts: [], pagination: null },
  recovery: [],
  profileInitial: "E",
  postCounts: { counts: { drafts: 2, scheduled: 1, past: 0, failed: 0 }, latestFailedAt: null },
  trial: {
    status: "active",
    startsAt: "2026-09-29T00:00:00Z",
    expiresAt: "2026-10-06T00:00:00Z",
    daysRemaining: 7,
    postsPerPlatform: 10,
    maxThreadSegments: 20,
    platformUsage: {},
  },
  schedule: {
    kind: "schedule",
    hasPostingSlots: false,
    view: "day",
    anchorDate: "2026-09-29",
    previousAnchorDate: "2026-09-28",
    nextAnchorDate: "2026-09-30",
    todayAnchorDate: "2026-09-29",
    timeZone: "Europe/Berlin",
    periodLabel: "Tuesday, 29 September",
    rangeStart: "2026-09-28T22:00:00Z",
    rangeEnd: "2026-09-29T22:00:00Z",
    days: [
      {
        date: "2026-09-29",
        weekday: "Tuesday",
        weekdayShort: "Tue",
        dayNumber: 29,
        inPeriod: true,
        isToday: true,
        entries: [
          {
            id: "slot",
            kind: "slot",
            at: "2026-09-29T14:30:00Z",
            localTime: "16:30",
            isPast: false,
            postId: null,
            message: null,
            status: "open",
            platforms: [],
            errorMessage: null,
          },
        ],
      },
    ],
    summary: { openSlotCount: 1, scheduledCount: 0, publishedCount: 0, failedCount: 0, pastCount: 0 },
  },
};
const previewVideoPath = "/preview-video.webm";
const previewVideo = {
  id: "preview-video",
  type: "video",
  filename: "preview-video.webm",
  size: 0,
};
const previewPhoto = await sharp({
  create: { width: 96, height: 128, channels: 3, background: "#39799c" },
})
  .png()
  .toBuffer();
const previewVoiceover = Buffer.alloc(44 + 12_000);
previewVoiceover.write("RIFF", 0);
previewVoiceover.writeUInt32LE(previewVoiceover.length - 8, 4);
previewVoiceover.write("WAVEfmt ", 8);
previewVoiceover.writeUInt32LE(16, 16);
previewVoiceover.writeUInt16LE(1, 20);
previewVoiceover.writeUInt16LE(1, 22);
previewVoiceover.writeUInt32LE(24_000, 24);
previewVoiceover.writeUInt32LE(48_000, 28);
previewVoiceover.writeUInt16LE(2, 32);
previewVoiceover.writeUInt16LE(16, 34);
previewVoiceover.write("data", 36);
previewVoiceover.writeUInt32LE(previewVoiceover.length - 44, 40);
const fixture = `
const launch = ${JSON.stringify(workspace)};
if (location.search.includes('week') || location.search.includes('month')) {
 const slot=launch.schedule.days[0].entries[0];
 launch.schedule.view='week'; launch.schedule.periodLabel='Sep 28 – Oct 4, 2026';
 launch.schedule.days=Array.from({length:7},(_,i)=>{const date=new Date(Date.UTC(2026,8,28+i)); return {date:date.toISOString().slice(0,10),weekday:date.toLocaleDateString('en-US',{weekday:'long',timeZone:'UTC'}),weekdayShort:date.toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'}),dayNumber:date.getUTCDate(),inPeriod:true,isToday:i===1,entries:i===1?[slot]:i===3?[{...slot,id:'post',kind:'post',postId:'example',message:'A little behind the scenes from today’s launch.',platforms:['x','linkedin'],status:'scheduled',localTime:'10:00'}]:[]};});
 launch.schedule.summary.scheduledCount=1;
 if(location.search.includes('month')) {
   launch.schedule.view='month'; launch.schedule.periodLabel='September 2026';
   launch.schedule.days=Array.from({length:35},(_,i)=>{const date=new Date(Date.UTC(2026,7,31+i));return {date:date.toISOString().slice(0,10),weekday:date.toLocaleDateString('en-US',{weekday:'long',timeZone:'UTC'}),weekdayShort:date.toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'}),dayNumber:date.getUTCDate(),inPeriod:date.getUTCMonth()===8,isToday:i===29,entries:i===29?Array.from({length:5},(_,j)=>({...slot,id:"slot-"+j})):[]};});
 }
 launch.posts.posts=[{id:'example',message:'A little behind the scenes from today’s launch.',status:'draft',accounts:[{accountId:'x',platform:'x'},{accountId:'linkedin',platform:'linkedin'}],scheduledFor:null}];

}
if (location.search.includes('youtube-post')) {
 const day=launch.schedule.days.find(item=>item.isToday);
 day.entries.push({...day.entries[0],id:'post:video',kind:'post',postId:'video',message:'Studio tour',platforms:['youtube','x'],status:'scheduled'});
 launch.posts.posts=[{id:'video',message:'Studio tour',status:'scheduled',accounts:[{accountId:'youtube',platform:'youtube',displayName:'YouTube'},{accountId:'x',platform:'x'}],scheduledFor:day.entries[0].at}];
}
if (location.search.includes('guess-zone')) { launch.preferences.timeZoneConfirmed=false; launch.preferences.timeZone='UTC'; }
if (location.search.includes('localized-times')) {
 for (const day of launch.schedule.days) for (const entry of day.entries) {
   entry.localTime=new Intl.DateTimeFormat('en-US',{timeZone:launch.schedule.timeZone,hour:'numeric',minute:'2-digit'}).format(new Date(entry.at));
 }
}
const query=new URLSearchParams(location.search);
const fitting=query.has('image-fitting');
if(fitting) { launch.imageFittingEnabled=true; launch.features.push('IMAGE_FITTING'); }
const fittingIssue={platform:'instagram',severity:'error',code:'image_format_unsupported',message:'The image format is unsupported.'};

const teamChoice={id:'launch-team',name:'Launch Studio',color:'#60a5fa'};
const teamAccount={accountId:'team-linkedin',platform:'linkedin',username:'launchstudio',displayName:'Launch Studio LinkedIn'};
const teamTikTok={accountId:'team-tiktok',platform:'tiktok',username:'launchstudio',displayName:'Launch Studio TikTok'};
const teamLinkedInSecond={accountId:'team-linkedin-second',platform:'linkedin',username:'launchnews',displayName:'Launch News'};
const teamYouTube={accountId:'team-youtube',platform:'youtube',username:'launchstudio',displayName:'Launch Studio YouTube'};
const teamAccounts=[teamAccount,teamTikTok,teamLinkedInSecond,teamYouTube];
const sampleImage='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2QAAAAASUVORK5CYII=';
const videoPhoto=${JSON.stringify(previewPhoto.toString("base64"))};
const previewReady=query.has('slow-preview-assets')
  ? new Promise(resolve=>{window.releasePhotoPreviews=resolve;})
  : Promise.resolve();
const imported=query.has('slow-photo-import')
  ? new Promise(resolve=>{window.finishPhotoImport=resolve;})
  : Promise.resolve();

const photoVideo={
  id:'df86122a-4f46-464b-af40-e834f88edb71',revision:0,status:'draft',
  project:{schemaVersion:1,name:'Parallax trip',aspectRatio:'9:16',shots:[1,2].map(n=>({id:'s'+n,assetId:'p'+n,frames:30,direction:'right',intensity:0.105,fit:'cover',caption:'',captionPosition:'bottom'}))},
  assets:[1,2].map(n=>({id:'p'+n,name:'Photo '+n,url:location.origin.replace('127.0.0.1','localhost')+'/fixture-photo?id='+n})),video:null
};

const team={id:teamChoice.id,states:[{id:'draft',kind:'draft',name:'Draft'},{id:'review',kind:'review',name:'In review'},{id:'approved',kind:'approved',name:'Approved'}],accounts:teamAccounts.map(account=>({...account,id:account.accountId,platformAccountId:'native-'+account.accountId})),files:[],posts:[]};
if(query.has('section-parity')){
 launch.analyticsEnabled=true;
 launch.inboxEnabled=true;
 launch.teamWorkspacesEnabled=true;
 launch.features.push('POST_ANALYTICS','SOCIAL_INBOX','TEAM_WORKSPACES');
 launch.canCollaborate=!query.has('readonly');
 Object.assign(team,{...teamChoice,icon:'◉',description:'Editorial team',creatorId:'team-admin',
   member:{userId:'team-admin',role:'Admin',approver:true},
   members:[{userId:'team-admin',role:'Admin',approver:true,user:{name:'Editorial admin',email:'editor@example.test'}}],
   invites:[],files:[{id:"private-image",filename:"private.png",mime:"image/png",size:atob(sampleImage).length}],states:team.states.map((state,position)=>({...state,position}))});
}
let inboxReply;
function inboxFeed(workspaceId) {
 const scope=workspaceId ? 'Team' : 'Personal';
 return {canManage:!query.has('readonly'),accounts:[{id:'scope-inbox',platform:'bluesky',name:scope,hasMore:false,canSync:false}],
   items:[{id:'inbox-1',kind:'comment',platform:'bluesky',accountId:'scope-inbox',accountName:scope,postId:'published',
     sourceBody:'Published post',body:scope+' comment',createdAt:'2026-09-29T14:00:00Z',canReply:true,canLike:true,liked:false,
     ...(inboxReply && {reply:{status:'sent',body:inboxReply}})}]};
}
function analyticsSummary(args) {
 return {period:{key:args.period,start:'2026-09-01T00:00:00Z',end:'2026-09-29T23:59:59Z',timeZone:args.timeZone,granularity:'day',previous:null},
   mode:'published',totals:{posts:1,publications:1,metrics:{engagements:4}},previous:null,change:null,
   byAccount:[],byPlatform:[],followers:[],platforms:['bluesky'],timeline:[],notices:[],
   bestTimes:{byHour:[],byWeekday:[],bySlot:[]},coverage:{publications:1,withData:1,lastUpdatedAt:null,stale:0,pending:0}};
}
if(query.has('team-calendar')){
 launch.schedule.workspaceChoices=[{id:null,name:'Personal Workspace',color:'none'},teamChoice];
 launch.schedule.workspace=launch.schedule.workspaceChoices[0];
 launch.schedule.canReadAccounts=true;
}
function teamCalendar(args){
 const date=args.date||launch.schedule.anchorDate;
 const items=team.posts.filter(p=>p.plannedAt.slice(0,10)===date);
 const {canReadAccounts,...calendar}=launch.schedule;
 return {...calendar,timeZone:args.timeZone,view:args.view,anchorDate:date,previousAnchorDate:'2099-09-28',nextAnchorDate:'2099-09-30',todayAnchorDate:'2099-09-29',periodLabel:'Launch Studio calendar',workspace:teamChoice,workspacePermissions:{canReadAccounts:true,canEdit:true,canApprove:true,canSchedule:true},
   summary:{openSlotCount:0,plannedCount:items.filter(p=>!p.deliveredAt).length,scheduledCount:items.filter(p=>p.deliveredAt).length,publishedCount:0,failedCount:0,pastCount:0},
   days:[{date,weekday:'Tuesday',weekdayShort:'Tue',dayNumber:Number(date.slice(-2)),inPeriod:true,isToday:true,entries:items.map(p=>({id:'post:'+p.id,kind:'post',at:p.plannedAt,localTime:'5:00 PM',isPast:false,postId:p.id,message:p.title,status:p.deliveredAt?'scheduled':'draft',platforms:['linkedin'],errorMessage:null,workflowState:team.states.find(item=>item.id===p.stateId).name}))}]};
}

if (query.has('onboarding')) {
 const destinations=launch.accounts;
 launch.accounts=[];
 launch.hasPost=query.has('existing-post');
 launch.onboarding={dismissalId:query.has('skip')?'skip-demo':query.has('existing-post')?'existing-post-demo':'onboarding-demo',trialDays:7};
 const opening=structuredClone(launch);
 window.finishConnecting=()=>{ launch.accounts=destinations; };
 window.replayOpening=()=>{
   const widget=document.querySelector('iframe').contentWindow;
   widget.dispatchEvent(new widget.CustomEvent('openai:set_globals',{detail:{globals:{toolOutput:opening}}}));
 };
 window.finishOnboarding=()=>{ launch.hasPost=true; };
}
if (location.search.includes('readonly')) { launch.canWrite=false; launch.canValidate=false; }
if (query.has('video-access')) launch.photoVideoEnabled=true;
if (query.has('launch-video')) { launch.kind='editor_launch'; launch.photoVideoEnabled=true; launch.openPhotoVideo=true; }
if (query.has('no-accounts')) launch.accounts=[];
if (query.has('no-defaults') || query.has('no-accounts')) launch.preferences.defaultAccountIds=[];
window.calls=[]; window.contexts=[]; window.messages=[]; window.links=[];
let session={kind:'editor',sessionId:'3e07953d-c01f-4a95-baf0-20b597ff9373',postId:null,revision:0,baseUpdatedAt:null,committing:false,proposal:null,status:'new',scheduledFor:null,content:{message:'',accountIds:launch.preferences.defaultAccountIds,media:[],thread:[],accountOptions:{},accountOverrides:{},quotePostId:null,repost:{enabled:false,delayHours:12}}};
window.propose=(patch)=>{ session={...session,proposal:{patch,explanation:'Shorter proposed text',revision:session.revision}}; document.querySelector('iframe').contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[],structuredContent:session}},'*'); };
window.openPersonalEditor=()=>{
 session={...session,postId:'personal-entry',status:'draft',content:{...session.content,message:'Personal editor draft'}};
 document.querySelector('iframe').contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[],structuredContent:{...launch,kind:'editor_launch',requestedPostId:'personal-entry'}}},'*');
};
window.removeSelection=()=>document.querySelector('iframe').contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{'openai/modelContext':null}},'*');
const videoMedia=[{...${JSON.stringify(previewVideo)},url:location.origin+'${previewVideoPath}'}];
if (query.has('editor-video')) session.content.media=videoMedia;
if (fitting) session.content.quotePostId='quote-source';
if(query.has('review')) {
 launch.kind='post_preview'; launch.previews=['x','linkedin'].map(platform=>({accountId:platform,platform,platformLabel:platform==='x'?'X':'LinkedIn',accountLabel:'Test '+platform,data:{platform,account:{id:platform,platform,displayName:'Test '+platform,username:'simplepost',profilePicture:null},message:'Scheduled review content',media:videoMedia,thread:[],options:{},previewDate:'2026-09-29T14:30:00Z'}}));
}
window.addEventListener('message', async event => {
 const req=event.data; if(req.jsonrpc!=='2.0') return;
 const send=(result)=>event.source.postMessage({jsonrpc:'2.0',id:req.id,result},'*');
 if(req.method==='ui/notifications/size-changed' && query.has('inline')) {
   document.querySelector('iframe').style.height=req.params.height+'px';
 }
 else if(req.method==='ui/initialize') {
   if(query.has('slow-bridge')) await new Promise(resolve=>{ window.resumeBridge=resolve; });
   send({protocolVersion:req.params.protocolVersion,hostInfo:{name:'SimplePost smoke host',version:'1'},hostCapabilities:{serverTools:{},openLinks:{},updateModelContext:{text:{},structuredContent:{}},message:{text:{}}},hostContext:{theme:'dark',locale:new URLSearchParams(location.search).get('locale') || 'en',displayMode:query.has('inline')?'inline':'fullscreen',availableDisplayModes:['inline','fullscreen']}});
 }
 else if(req.method==='ui/notifications/initialized') {
   if(query.has('photo-video')) event.source.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[],structuredContent:query.has('pick')?{kind:'photo_video_start'}:photoVideo}},'*');
   else if(location.search.includes('launch-error')) event.source.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{isError:true,content:[{type:'text',text:'The workspace could not be opened. Reconnect SimplePost and try again.'}]}},'*');
   else if(location.search.includes('missing-result')) { /* Sidebar host did not deliver the opening result. */ }
   else if(location.search.includes('late-globals')) setTimeout(()=>{
     event.source.openai={toolOutput:launch};
     event.source.dispatchEvent(new event.source.CustomEvent('openai:set_globals',{detail:{globals:{toolOutput:launch}}}));
   },100);
   else event.source.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[],structuredContent:location.search.includes('legacy-schedule')?launch.schedule:launch}},'*');
 }
 else if(req.method==='tools/call') {
   const {name,arguments:args}=req.params; window.calls.push({name,args}); let result;
   if(name==='get_photo_video_voiceover_access') {
     send({content:[],_meta:{monthlyMinutes:query.has('paid-voiceover')?90:0}});
     return;
   }
   if(name==='generate_photo_video_voiceover') {
     send({content:[],_meta:{id:'generated-voiceover',name:'AI voiceover',url:location.origin.replace('127.0.0.1','localhost')+'/fixture-voiceover.wav'}});
     return;
   }
   if(name==='read_photo_video_asset') {
     if(args.assetId==='generated-voiceover') {
       send({content:[],_meta:{type:'audio/wav',base64:${JSON.stringify(previewVoiceover.toString("base64"))},next:null}});
       return;
     }
     await previewReady;
     const bytes=atob(videoPhoto);
     const next=args.offset===0?32:null;
     send({content:[],_meta:{type:'image/png',base64:btoa(bytes.slice(args.offset,next??undefined)),next}});
     return;
   }
   if(name==='prepare_photo_video_depth') {send({content:[],_meta:{depthPng:videoPhoto}});return;}
   if(name==='prepare_photo_video_upload') {
     send({content:[],_meta:args.file?{publicUrl:location.origin+'/fixture-audio/'+args.file.file_id}:{uploadUrl:location.origin+'/fixture-upload',publicUrl:location.origin+'/fixture-upload'}});
     return;
   }
   if(name==='save_photo_video_editor') {photoVideo.project=args.project;photoVideo.revision++;result=photoVideo;}
   else if(name==='render_photo_video') {
     photoVideo.status='ready';
     photoVideo.video={url:location.origin+'/preview-video.webm'};
     photoVideo.downloadUrl=photoVideo.video.url;
     photoVideo.postUrl=location.origin+'/schedule?fromVideo='+photoVideo.id+'&revision='+photoVideo.revision;
     result=photoVideo;
   }
   else if(name==='create_photo_video') {
     await imported;
     result=photoVideo;
   }
   else if(name==='get_photo_video') result=photoVideo;
   else if(name==='start_post_editor_session'||name==='read_post_editor_session') result=session;
   else if(name==='update_post_editor_session') { if(args.expectedRevision!==session.revision) throw Error('stale'); session={...session,content:args.content,revision:session.revision+1,proposal:null}; result=session; }
   else if(name==='update_simplepost_settings') { launch.preferences={...launch.preferences,...args.set,timeZoneConfirmed:true}; result=launch.preferences; }
   else if(name==='get_schedule'&&args.workspaceId===teamChoice.id) result=teamCalendar(args);
   else if(name==='list_workspaces') result={personal:{name:'Personal Workspace',color:'none'},workspaces:[{...teamChoice,role:'Admin',canManage:true}],invites:[]};
   else if(name==='get_simplepost_team_workspace'&&args.workspaceId===teamChoice.id) { send({content:[],structuredContent:{ready:true},_meta:team});return; }
   else if(name==='get_analytics_summary') result={summary:analyticsSummary(args)};
   else if(name==='list_post_analytics') result={posts:[],pagination:{page:1,limit:20,total:0,totalPages:0}};
   else if(name==='refresh_analytics') result={posts:{failed:0,refreshed:0,succeeded:0,skipped:0},accounts:0};
   else if(name==='list_inbox_items') result=inboxFeed(args.workspaceId);
   else if(name==='reply_to_inbox_item') { inboxReply=args.body;result={status:'sent'}; }
   else if(name==='read_workspace_file'&&args.workspaceId===teamChoice.id&&args.fileId==='private-image') result={mime:'image/png',size:atob(sampleImage).length,...(args.offset===0&&{base64:sampleImage})};
   else if(name==='get_team_workspace'&&args.workspaceId===teamChoice.id) result={...team,posts:args.postId?team.posts.filter(p=>p.id===args.postId):team.posts};
   else if(name==='get_workspace_connections'&&args.workspaceId===teamChoice.id) result={accounts:teamAccounts};
   else if(name==='get_tiktok_creator_info') result={creatorInfo:{creatorUsername:'simplepost',privacyLevelOptions:['PUBLIC_TO_EVERYONE','SELF_ONLY'],commentDisabled:false,duetDisabled:false,stitchDisabled:false,canPost:true}};
   else if(name==='upload_media') result={type:'image',url:location.origin+'/test-image.png',filename:'test-image.png',size:10,mimeType:'image/png'};
   else if(name==='inspect_posts' && args.postId==='quote-source') result={posts:[{id:'quote-source',message:'An earlier launch post.',accountIds:['x'],status:'posted',scheduledFor:null}]};
   else if(name==='list_accounts') result={accounts:launch.accounts,connectionLinks:[{platform:'bluesky',name:'Bluesky',connectionType:'oauth',url:'https://app.simplepost.social/accounts?onboarding=connect&platform=bluesky&handoffToken=fixture'}]};
   else if(name==='update_workspace_post'&&args.workspaceId===teamChoice.id) {
     const command=args.command;
     let item=team.posts.find(p=>p.id===command.postId);
     if(command.action==='createPost'){
       item={...command,title:command.variants.find(v=>v.caption.trim())?.caption.trim().slice(0,80)||'Untitled post',id:'launch-post',stateId:'draft',revision:1,reviews:[],events:[],currentReviewId:null,deliveredAt:null};
       team.posts.push(item);
     }else if(command.action==='submit'){
       item.stateId='review';item.currentReviewId='launch-review';item.reviews=[{id:'launch-review',snapshot:{variants:item.variants},outcome:null}];
     }else if(command.action==='decide'){
       item.stateId=command.outcome==='approved'?'approved':'progress';item.reviews[0].outcome=command.outcome;
       if(command.outcome==='approved'&&item.plannedAt)item.deliveredAt='2099-09-29T16:00:00Z';
     }else if(command.action==='release'){
       item.deliveredAt='2099-09-29T16:00:00Z';
     }else throw Error('Unexpected workspace command '+command.action);
     result={id:item.id,postId:item.id};
   }
   else if(name==='get_schedule') { if(args.view) launch.schedule.view=args.view;if(args.date)launch.schedule.anchorDate=args.date;result=launch.schedule;}
   else if(name==='get_simplepost_workspace') { if(args.timeZone) launch.schedule.timeZone=args.timeZone; if(args.view) launch.schedule.view=args.view; if(args.date) launch.schedule.anchorDate=args.date; result={...launch,recovery:[{id:session.sessionId,postId:session.postId,message:session.content.message,updatedAt:new Date().toISOString(),revision:session.revision,committing:false}]}; }
   else if(name==='commit_post_editor_session') { session={...session,postId:'saved',status:args.mode==='draft'?'draft':'scheduled',revision:session.revision+1}; result={editor:session,outcome:{post:{id:'saved'}}}; }
   else if(name==='validate_post_editor_session') {
     const original=fitting && session.content.media.some(file=>!file.url.includes('fitted=1'));
     const errors=original && !args.imageFit ? [fittingIssue] : [];
     result={summary:{isValid:!errors.length,errors,warnings:[]},results:[],fittingIssues:errors};
     if(fitting && args.imageFit) result.fittedContent={...args.imageSource,media:args.imageSource.media.map(file=>({...file,url:file.url+'?fitted=1'}))};
   }
   else if(name==='read_post_editor_options') result=args.operation.kind==='boards'?{boards:[{id:'sample-board',name:'Launch ideas',description:null,pinCount:4}]}:{hasConfiguredSlots:query.has('image-fitting'),slots:query.has('image-fitting')?[{date:'2099-01-03T08:30:00Z',booked:false}]:[]};
   else throw Error('Unexpected tool '+name);
   if(window.failNextEditorStart && name==='start_post_editor_session') {
     window.failNextEditorStart=false;
     send({isError:true,content:[{type:'text',text:'Could not start this working copy.'}]});
   } else if(window.failNextScheduledTab && name==='get_simplepost_workspace' && args.status==='scheduled') {
     window.failNextScheduledTab=false;
     send({isError:true,content:[{type:'text',text:'Could not load scheduled posts.'}]});
   } else if(location.search.includes('missing-result-error') && name==='get_simplepost_workspace' && window.calls.length===1) send({isError:true,content:[{type:'text',text:'The workspace request failed. Please try again.'}]});
   else {
     send({content:[],structuredContent:result});
     if(location.search.includes('legacy-schedule') && name==='get_workspace_connections')
       event.source.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[],structuredContent:result}},'*');
   }
 } else if(req.method==='ui/update-model-context'){
   window.contexts.push(req.params);
   if (!query.has('silent-context')) send({});
 }
 else if(req.method==='ui/message'){window.messages.push(req.params);send({});}
 else if(req.method==='ui/open-link'){window.links.push(req.params);send({});}
 else if(req.id!==undefined) send({});
});
`;
const server = createServer(async (req, res) => {
  try {
    if (req.url === previewVideoPath) {
      res.setHeader("content-type", "video/webm");
      res.end(await readFile(path.resolve(root, "../sdk/tests/fixtures/slow.webm")));
    } else if (req.url === "/fixture-voiceover.wav") {
      res.writeHead(200, { "content-type": "audio/wav" }).end(previewVoiceover);
    } else if (req.url.startsWith("/fixture-photo?")) {
      res.writeHead(200, { "content-type": "image/png" }).end(previewPhoto);
    } else if (req.url === "/fixture-upload" && req.method === "PUT") {
      req.resume();
      res.writeHead(204).end();
    } else if (req.url.startsWith("/mcp-widgets/")) {
      const filename = path.basename(req.url.split("?")[0]);
      res.setHeader(
        "content-type",
        filename.endsWith(".woff2") ? "font/woff2" : filename.endsWith(".css") ? "text/css" : "text/javascript",
      );
      res.end(await readFile(path.join(root, "public/mcp-widgets", filename)));
    } else if (req.url.startsWith("/widget")) {
      const query = new URL(req.url, "http://localhost").searchParams;
      const name = query.has("photo-video")
        ? "photo-video"
        : req.url.includes("legacy-schedule")
          ? "schedule"
          : query.has("review")
            ? "post-preview"
            : req.url.includes("editor")
              ? "post-editor"
              : "workspace";
      const initialGlobals = req.url.includes("slow-bridge")
        ? "window.openai={toolOutput:" + JSON.stringify(workspace) + "};"
        : req.url.includes("invalid-initial")
          ? "window.openai={toolOutput:{}};"
          : req.url.includes("clipboard")
            ? "window.openai={uploadFile:async (file)=>({fileId:file.name}),getFileDownloadUrl:async()=>({downloadUrl:location.origin+'/test-image.png'})};"
            : "";
      const mount =
        name === "photo-video"
          ? "mountPhotoVideoWidget"
          : name === "schedule"
            ? "mountScheduleWidget"
            : name === "workspace"
              ? "mountWorkspaceWidget"
              : name === "post-preview"
                ? "mountPostPreviewWidget"
                : "mountPostEditorWidget";
      if (query.has("photo-video") || query.has("video-access")) {
        // ChatGPT's sandbox admits inline image data and allowlisted origins.
        // Object URLs must not be required for thumbnails or WebGL textures.
        res.setHeader("content-security-policy", "img-src 'self' data: http://localhost:" + server.address().port);
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      // Match the production widget's standards mode. Quirks mode forces
      // the SDK's max-content measurement to include the old iframe height.
      res.end(
        `<!doctype html><link rel="stylesheet" href="/mcp-widgets/${assets[name].stylesheet}"><div id="root"></div><script type="module">${initialGlobals}import {${mount}} from '/mcp-widgets/${assets[name].script}'; ${mount}();</script>`,
      );
    } else {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(
        `<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><script>${fixture}</script><iframe src="/widget${new URL(req.url, "http://localhost").search}"></iframe>`,
      );
    }
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.CI && process.platform === "linux" ? "chrome" : undefined,
    headless: true,
    args: process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: "America/Los_Angeles" });
  await page.clock.setFixedTime(new Date("2026-09-29T12:00:00Z"));
  const errors = [];
  const requestedLocales = new Set();
  page.on("request", (request) => {
    const locale = new URL(request.url()).pathname.match(/\/mcp-widgets\/locale-(.+)-[A-Z0-9]{8}\.js$/)?.[1];
    if (locale) requestedLocales.add(locale);
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("Widget error:", error.message);
  });
  await mkdir(path.resolve(root, "../e2e/test-results/extensions-smoke"), { recursive: true });
  await page.goto(`${base}/?week`);
  await expect(page.frameLocator("iframe").getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await page
    .frameLocator("iframe")
    .locator("body")
    .evaluate(() => document.fonts.ready);
  assert.equal(
    await page
      .frameLocator("iframe")
      .locator("body")
      .evaluate(() =>
        ["Inter", "JetBrains Mono"].every((name) =>
          [...document.fonts].some((font) => font.family.replaceAll('"', "") === name && font.status === "loaded"),
        ),
      ),
    true,
    "both Scheduler fonts must load",
  );
  await expect(page.frameLocator("iframe").getByRole("heading", { name: "Sep 28 – Oct 4, 2026" })).toBeVisible();
  const settings = page
    .frameLocator("iframe")
    .getByRole("button", { name: "Settings", exact: true })
    .filter({ hasText: "Settings" });
  await expect(settings).toBeVisible();
  assert.ok(
    await settings.evaluate(
      (button) => button.getBoundingClientRect().width < 150 && getComputedStyle(button).boxShadow === "none",
    ),
    "the calendar Settings control must be inline and unselected",
  );
  await settings.focus();
  await expect(settings).toBeFocused();
  assert.ok(await settings.evaluate((button) => getComputedStyle(button).outlineWidth !== "0px"));
  await page.screenshot({ path: path.resolve(root, "../e2e/test-results/extensions-smoke/calendar-desktop.png") });
  await page.frameLocator("iframe").getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Connected accounts", exact: true }),
  ).toBeVisible();
  await expect(
    page.frameLocator("iframe").getByText("Reconnect this account before posting.", { exact: true }),
  ).toBeVisible();
  await expect(page.frameLocator("iframe").getByText(/Trial posts remaining/)).toHaveCount(0);
  await page.screenshot({ path: path.resolve(root, "../e2e/test-results/extensions-smoke/accounts-desktop.png") });
  const xAccount = page
    .frameLocator("iframe")
    .locator("article")
    .filter({ hasText: "Reconnect this account before posting." });
  await xAccount.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.links.at(-1)?.url)).toContain("/accounts?reconnect=x");
  await xAccount.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.links.at(-1)?.url))
    .toBe("https://app.simplepost.social/accounts?disconnect=x");
  await page.setViewportSize({ width: 400, height: 900 });
  assert.equal(
    await page
      .frameLocator("iframe")
      .locator("body")
      .evaluate((el) => el.scrollWidth > window.innerWidth + 1),
    false,
    "accounts must fit narrow panels",
  );
  await page.screenshot({ path: path.resolve(root, "../e2e/test-results/extensions-smoke/accounts-sidebar.png") });
  await page.frameLocator("iframe").getByRole("button", { name: "Posts", exact: true }).click();
  await page.evaluate(() => (window.failNextScheduledTab = true));
  const workspaceFrame = page.frameLocator("iframe");
  await workspaceFrame.getByRole("button", { name: "Post actions" }).click();
  await workspaceFrame.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.links.at(-1)?.url))
    .toBe("https://app.simplepost.social/posts/example?action=delete");
  await workspaceFrame.getByRole("tab", { name: /^Scheduled/ }).click();
  await expect(workspaceFrame.getByRole("alert")).toHaveText("Could not load scheduled posts.");
  await expect(workspaceFrame.getByRole("tab", { name: /^Drafts/ })).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 400, height: 900 });
  assert.equal(
    await page
      .frameLocator("iframe")
      .locator("body")
      .evaluate((el) => el.scrollWidth > window.innerWidth + 1),
    false,
    "sidebar calendar must not overflow",
  );
  await page.screenshot({ path: path.resolve(root, "../e2e/test-results/extensions-smoke/calendar-sidebar.png") });
  await page.goto(`${base}/?month`);
  await expect(page.frameLocator("iframe").getByRole("radio", { name: "Month view", exact: true })).toHaveAttribute(
    "data-state",
    "on",
  );
  assert.equal(
    await page
      .frameLocator("iframe")
      .locator("body")
      .evaluate((el) => el.scrollWidth > window.innerWidth + 1),
    false,
    "narrow month must not overflow",
  );
  await page.frameLocator("iframe").getByRole("button", { name: "Open Tuesday, September 29 in day view" }).click();
  await expect(page.frameLocator("iframe").getByRole("radio", { name: "Day view", exact: true })).toHaveAttribute(
    "data-state",
    "on",
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/?month`);
  await page.screenshot({ path: path.resolve(root, "../e2e/test-results/extensions-smoke/calendar-month.png") });
  // The server's localTime is a display label, including AM/PM. Exercise all
  // calendar surfaces with a browser timezone different from the workspace.
  for (const query of ["localized-times", "week&localized-times", "month&localized-times"]) {
    await page.goto(`${base}/?${query}`);
    const slot = page
      .frameLocator("iframe")
      .getByRole("button", { name: /4:30 PM/ })
      .first();
    await expect(slot).toBeVisible();
    if (query !== "localized-times")
      await expect(slot).toHaveAttribute("title", "Schedule a post for Tuesday, September 29 at 4:30 PM");
  }
  await page.goto(`${base}/?legacy-schedule&week&localized-times`);
  await expect(page.frameLocator("iframe").getByRole("heading", { name: "Sep 28 – Oct 4, 2026" })).toBeVisible();
  await expect(
    page.frameLocator("iframe").getByText("4:30 PM", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  // A post with YouTube opens in the web app from both calendars, never in the chat editor.
  for (const query of ["youtube-post", "week&youtube-post", "legacy-schedule&week&youtube-post"]) {
    await page.goto(`${base}/?${query}`);
    const video = page.frameLocator("iframe").getByRole("button", { name: /Studio tour.*Open the web app/ });
    await video.filter({ visible: true }).first().click();
    await expect.poll(() => page.evaluate(() => window.links.at(-1)?.url)).toBe(`${base}/posts/video`);
    await expect(page.frameLocator("iframe").getByRole("button", { name: "Edit selected post" })).toHaveCount(0);
    await page.screenshot({
      path: path.resolve(root, `../e2e/test-results/extensions-smoke/${query.replaceAll("&", "-")}.png`),
    });
  }
  await page.goto(`${base}/?youtube-post`);
  const videoPosts = page.frameLocator("iframe");
  await videoPosts.getByRole("button", { name: "Edit", exact: true }).first().click();
  await expect
    .poll(() => page.evaluate(() => window.links.at(-1)?.url))
    .toBe("https://app.simplepost.social/posts/video/edit");
  assert.equal(
    await page.evaluate(() => window.calls.some(({ name }) => name === "start_post_editor_session")),
    false,
    "A post with YouTube must not open in the chat editor",
  );
  // An inline host adopts the size reported by the widget. The tall, stacked
  // week must shrink again when the user opens a day or widens the chat.
  await page.setViewportSize({ width: 740, height: 900 });
  await page.goto(`${base}/?legacy-schedule&week&inline`);
  const inlineCalendar = page.frameLocator("iframe");
  const frameHeight = () => page.locator("iframe").evaluate((frame) => frame.clientHeight);
  await expect.poll(frameHeight).toBeGreaterThan(900);
  await inlineCalendar.getByRole("button", { name: "Open Tuesday, September 29 in day view" }).click();
  await expect.poll(frameHeight).toBeLessThan(900);
  await inlineCalendar.getByRole("radio", { name: "Week view", exact: true }).click();
  await expect.poll(frameHeight).toBeGreaterThan(900);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(frameHeight).toBeLessThan(900);
  await page.goto(`${base}/?localized-times`);
  await page
    .frameLocator("iframe")
    .getByRole("button", { name: /4:30 PM/ })
    .click();
  await page.frameLocator("iframe").getByRole("button", { name: "Draft for this slot" }).click();
  await expect(page.frameLocator("iframe").getByRole("radio", { name: "Schedule for Later" })).toBeChecked();
  await expect(page.frameLocator("iframe").getByRole("button", { name: /4:30 PM.*Europe\/Berlin/ })).toBeVisible();
  await page.goto(base);
  const ui = page.frameLocator("iframe");
  await expect(ui.getByRole("heading", { name: "Tuesday, September 29, 2026" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.calls.map((call) => call.name))).toEqual(["list_accounts"]);
  await expect(ui.getByRole("tab", { name: /Drafts.*2/ })).toBeVisible();
  await expect(ui.getByText("You are on the free trial. 7 days left.")).toBeVisible();
  await page.goto(`${base}/?launch-error`);
  await expect(ui.getByRole("alert")).toContainText("Reconnect SimplePost and try again.");
  assert.equal(await page.evaluate(() => window.calls.length), 0, "launch errors must not automatically retry");
  await ui.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Tuesday, September 29, 2026" })).toBeVisible();
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter((call) => call.name !== "list_accounts").map((call) => call.name)),
    ["get_simplepost_workspace"],
    "Retry reads the workspace without creating a post",
  );
  await page.goto(`${base}/?late-globals&invalid-initial`);
  await expect(ui.getByRole("heading", { name: "Tuesday, September 29, 2026" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.calls.map((call) => call.name))).toEqual(["list_accounts"]);
  await page.goto(`${base}/?missing-result`);
  await expect(ui.getByRole("heading", { name: "Tuesday, September 29, 2026" })).toBeVisible({ timeout: 10_000 });
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter((call) => call.name !== "list_accounts").map((call) => call.name)),
    ["get_simplepost_workspace"],
    "missing sidebar data falls back to one read-only workspace request",
  );
  await page.goto(`${base}/?missing-result-error`);
  await expect(ui.getByRole("alert")).toContainText("The workspace request failed.", { timeout: 10_000 });
  assert.equal(await page.evaluate(() => window.calls.length), 1, "a failed recovery must not retry itself");
  await ui.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Tuesday, September 29, 2026" })).toBeVisible();
  assert.equal(
    await page.evaluate(() => window.calls.filter((call) => call.name === "get_simplepost_workspace").length),
    2,
    "a user retry can recover after the failed read",
  );
  await page.goto(base);
  await expect(ui.getByRole("heading", { name: "Tuesday, September 29, 2026" })).toBeVisible();
  await ui.getByRole("button", { name: /16:30/ }).click();
  await expect(ui.getByText("Selected slot: 16:30 · Europe/Berlin")).toBeVisible();
  await ui.getByRole("button", { name: "Ask ChatGPT", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.messages))).toMatch(/selected slot/);
  await page.evaluate(() => window.removeSelection());
  await expect(ui.getByText("Selected slot: 16:30 · Europe/Berlin")).toHaveCount(0);
  await ui.getByRole("button", { name: /16:30/ }).click();
  await ui.getByRole("button", { name: "Draft for this slot" }).click();
  await expect(ui.getByRole("heading", { name: "Create a post" })).toBeVisible();
  await expect(ui.getByRole("radio", { name: "Schedule for Later" })).toBeChecked();
  await expect(ui.getByRole("button", { name: /4:30 PM.*Europe\/Berlin/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.contexts))).toMatch(/editorSessionId/);
  await expect(ui.getByLabel("Message", { exact: true })).toBeVisible();
  await ui.getByLabel("Message", { exact: true }).fill("Launch day. Working on the details.");
  await expect(ui.locator("simple-post-preview")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.calls.filter((c) => c.name === "update_post_editor_session").length))
    .toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.contexts))).toMatch(/editorSessionId/);
  // Preview component renders in Shadow DOM, so Playwright sees live text.
  await ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("Launch day. Working on the details.");
  await ui.getByRole("button", { name: /^Settings for LinkedIn:/ }).click();
  await ui.getByLabel("Message", { exact: true }).fill("LinkedIn version");
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("LinkedIn version");
  const setWidgetLocale = (locale) =>
    page.evaluate(
      (locale) =>
        document.querySelector("iframe").contentWindow.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/host-context-changed",
            params: { locale },
          },
          "*",
        ),
      locale,
    );
  await setWidgetLocale("ja-JP");
  await expect(ui.getByLabel("メッセージ", { exact: true })).toHaveValue("LinkedIn version");
  const audience = ui.getByRole("combobox", { name: /公開設定/ });
  await audience.click();
  await ui.getByRole("option", { name: "つながりのみ" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.filter((c) => c.name === "update_post_editor_session").at(-1)?.args.content.accountOptions
            .linkedin?.visibility,
      ),
    )
    .toBe("CONNECTIONS");
  await setWidgetLocale("en-US");
  await expect(ui.getByLabel("Message", { exact: true })).toHaveValue("LinkedIn version");
  await ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("Launch day. Working on the details.");
  await ui.getByRole("button", { name: "Shared content", exact: true }).click();
  await mkdir(path.resolve(root, "../e2e/test-results/extensions-smoke"), { recursive: true });
  await ui.locator("body").evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: path.resolve(root, "../e2e/test-results/extensions-smoke/editor-two-platforms.png"),
    fullPage: true,
  });
  // A typical long handle fits on one line in the desktop composer.
  const threadsPicker = ui.getByTestId("account-toggle-threads-threads");
  await expect(threadsPicker).toHaveAttribute("title", "Threads: @wildflowerstudio");
  const handle = threadsPicker.locator("bdi");
  await expect(handle).toHaveCSS("white-space", "nowrap");
  assert.ok(await handle.evaluate((element) => element.scrollWidth <= element.clientWidth));
  // Removing and restoring a destination must keep its custom copy.
  const linkedinPicker = ui.getByTestId("account-toggle-linkedin-linkedin");
  await linkedinPicker.click();
  await expect(linkedinPicker).toHaveAttribute("aria-pressed", "false");
  await expect(ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true })).toHaveCount(0);
  await linkedinPicker.click();
  await expect(linkedinPicker).toHaveAttribute("aria-pressed", "true");
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("LinkedIn version");
  await linkedinPicker.click();
  await ui.getByTestId("account-toggle-x-x").click();
  await expect(ui.getByRole("region", { name: "Post to", exact: true })).toContainText("0 selected");
  await ui.getByTestId("account-toggle-x-x").click();
  await linkedinPicker.click();
  await expect(ui.getByRole("region", { name: "Post to", exact: true })).toContainText("2 selected");
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("LinkedIn version");
  for (const platform of [
    "bluesky",
    "instagram",
    "facebook",
    "threads",
    "youtube",
    "tiktok",
    "pinterest",
    "telegram",
    "forem",
  ])
    await ui.getByTestId(`account-toggle-${platform}-${platform}`).click();
  await expect(ui.getByRole("tab")).toHaveCount(11);
  for (const tab of await ui.getByRole("tab").all()) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(ui.locator("simple-post-preview")).toHaveCount(1);
  }
  await ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true }).click();
  await ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true }).press("ArrowRight");
  await expect(ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true })).toBeFocused();
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).press("Home");
  await expect(ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true })).toBeFocused();
  await expect(ui.getByText("Working copy saved · draft not saved yet", { exact: true })).toBeVisible();
  await page.evaluate(() => window.propose({ message: "Suggested shared text" }));
  await expect(ui.getByRole("heading", { name: "Proposed writing changes" })).toBeVisible();
  await ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("Launch day. Working on the details.");
  await ui.getByRole("button", { name: "Apply to working copy" }).click();
  await ui.getByRole("tab", { name: "Preview X (Twitter) for Test x", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("Suggested shared text");
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("LinkedIn version");
  await ui.getByRole("radio", { name: "Save as Draft" }).click();
  await ui.getByRole("button", { name: /^Save draft$/i }).click();
  await expect(ui.getByText("Draft saved. Nothing will be published.")).toBeVisible();
  for (const platform of ["bluesky", "instagram", "facebook", "threads", "youtube", "pinterest", "telegram", "forem"])
    await ui.getByTestId(`account-toggle-${platform}-${platform}`).click();
  await ui.getByRole("button", { name: "Add media", exact: true }).first().click();
  await ui.getByLabel("Image or video URL").fill("https://example.com/image.png");
  await ui.getByRole("button", { name: "Import media", exact: true }).click();
  await expect(ui.getByRole("button", { name: "Remove test-image.png", exact: true })).toBeAttached();
  await ui.getByRole("radio", { name: "Schedule for Later" }).click();
  const tikTokConsent = ui.getByRole("checkbox", { name: /By posting, you agree to TikTok/ });
  await expect(ui.getByRole("combobox", { name: /TikTok audience/ })).toBeEnabled();
  await ui.getByRole("combobox", { name: /TikTok audience/ }).click();
  await ui.getByRole("option", { name: "Only me" }).click();
  await expect(ui.getByRole("button", { name: "Schedule Post", exact: true })).toBeDisabled();
  await tikTokConsent.check();
  await ui.getByRole("button", { name: "Schedule Post", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.calls.filter((c) => c.name === "commit_post_editor_session").length),
    1,
    "review must not schedule",
  );
  await expect(ui.getByRole("button", { name: "Confirm schedule" })).toBeVisible();
  await mkdir(path.resolve(root, "../e2e/test-results/extensions-smoke"), { recursive: true });
  await page.screenshot({
    path: path.resolve(root, "../e2e/test-results/extensions-smoke/editor.png"),
    fullPage: true,
  });
  await ui.getByRole("button", { name: "Keep editing" }).click();
  await page.setViewportSize({ width: 400, height: 900 });
  await ui.locator("body").evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.resolve(root, "../e2e/test-results/extensions-smoke/draft-sidebar.png") });
  await expect(ui.getByLabel("Message", { exact: true })).toBeVisible();
  assert.equal(
    await ui.locator("body").evaluate((el) => el.scrollWidth > window.innerWidth + 1),
    false,
    "narrow editor must not overflow",
  );
  await ui.getByRole("button", { name: "Cancel", exact: true }).click();
  await ui.getByText("Recover a working copy", { exact: true }).click();
  await ui.getByRole("button", { name: /Suggested shared text ·/ }).click();
  await expect(ui.getByLabel("Message", { exact: true })).toHaveValue("Suggested shared text");
  await expect(ui.getByRole("button", { name: /4:30 PM.*Europe\/Berlin/ })).toBeVisible();
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).click();
  await expect(ui.locator("simple-post-preview")).toContainText("LinkedIn version");
  await ui.getByTestId("account-toggle-tiktok-tiktok").click();
  await ui.getByRole("button", { name: "Schedule Post", exact: true }).click();
  await ui.getByRole("button", { name: "Confirm schedule", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.calls.filter((call) => call.name === "commit_post_editor_session").at(-1)?.args),
    )
    .toMatchObject({ mode: "schedule", scheduledLocal: "2026-09-29T16:30", timeZone: "Europe/Berlin" });
  await page.goto(`${base}/?guess-zone`);
  await expect
    .poll(() => page.evaluate(() => window.calls.filter((c) => c.name === "update_simplepost_settings").length))
    .toBe(1);
  assert.equal(
    await page.evaluate(() => window.calls.find((c) => c.name === "update_simplepost_settings").args.set.timeZone),
    await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  await expect(ui.getByText(/Confirm your timezone/)).toHaveCount(0);
  await page.goto(`${base}/?readonly`);
  await expect(ui.getByRole("button", { name: "Create post", exact: true })).toHaveCount(0);
  await page.goto(`${base}/?onboarding`);
  const onboarding = ui.getByRole("dialog", { name: "Welcome to SimplePost" });
  await expect(onboarding.getByText("Your 7-day free trial has started.", { exact: true })).toBeVisible();
  await expect(onboarding.getByRole("listitem").nth(1).getByRole("img", { name: "Complete" })).toBeVisible();
  await onboarding.getByRole("button", { name: "Connect an account", exact: true }).click();
  await ui.getByRole("button", { name: /Bluesky/ }).click();
  await expect
    .poll(() => page.evaluate(() => window.links.at(-1)?.url))
    .toBe("https://app.simplepost.social/accounts?onboarding=connect&platform=bluesky&handoffToken=fixture");
  await page.evaluate(() => window.finishConnecting());
  const focusWidget = () => ui.locator("body").evaluate(() => window.dispatchEvent(new Event("focus")));
  await focusWidget();
  await expect(onboarding.getByRole("listitem").first().getByRole("img", { name: "Complete" })).toBeVisible();
  await ui.locator("body").evaluate((body) => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new DOMException("Clipboard blocked", "NotAllowedError")) },
    });
    document.addEventListener("copy", () => (body.dataset.copiedPrompt = window.getSelection()?.toString()), {
      once: true,
    });
  });
  await onboarding.getByRole("button", { name: "Copy prompt", exact: true }).click();
  await expect(ui.locator("body")).toHaveAttribute(
    "data-copied-prompt",
    "Create a social media post for my SimplePost accounts with something interesting we chatted about in the last days and show a preview",
  );
  await onboarding.getByRole("button", { name: "Write manually", exact: true }).click();
  await expect(ui.getByLabel("Message", { exact: true })).toBeVisible();
  await ui.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(onboarding).toBeVisible();
  await page.evaluate(() => window.finishOnboarding());
  await focusWidget();
  await expect(onboarding).toHaveCount(0);
  await page.goto(`${base}/?onboarding&existing-post`);
  await expect(ui.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await expect(onboarding).toHaveCount(0);
  await ui.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "New account", exact: true })).toBeVisible();
  await page.evaluate(() => window.finishConnecting());
  await focusWidget();
  const blueskyAccount = ui.getByRole("article").filter({ has: ui.getByText("Bluesky", { exact: true }) });
  await expect(blueskyAccount.getByRole("heading", { name: "@simplepost", exact: true })).toBeVisible();
  await page.evaluate(() => window.replayOpening());
  await expect(blueskyAccount.getByRole("heading", { name: "@simplepost", exact: true })).toBeVisible();
  await expect(ui.getByRole("heading", { name: "New account", exact: true })).toHaveCount(0);
  await page.goto(`${base}/?onboarding&skip`);
  await onboarding.getByRole("button", { name: "Skip setup", exact: true }).click();
  await page.reload();
  await expect(ui.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await expect(onboarding).toHaveCount(0);
  await page.goto(`${base}/?editor`);
  await expect(ui.getByRole("heading", { name: "Choose a draft to edit" })).toBeVisible();
  await ui.getByRole("button", { name: "Back to workspace", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await ui.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Connected accounts" })).toBeVisible();
  const playPreviewVideo = async () => {
    const video = ui.locator("simple-post-preview video[controls]");
    await expect(video).toBeVisible();
    await expect.poll(() => video.evaluate((element) => element.readyState)).toBeGreaterThanOrEqual(2);
    await video.click();
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0.2);
  };
  // The main toolbar opens a writable composer and can retry a failed start.
  await page.goto(base);
  await page.evaluate(() => (window.failNextEditorStart = true));
  const createPost = ui.getByRole("button", { name: "Create post", exact: true });
  await createPost.click();
  await expect(ui.getByRole("alert")).toHaveText("Could not start this working copy.");
  await createPost.click();
  await ui.getByLabel("Message", { exact: true }).fill("A new draft from the dashboard.");
  await ui.getByRole("button", { name: "Add to thread" }).click();
  await ui.getByPlaceholder("Continue your thread…").fill("A shared follow-up.");
  await ui.getByRole("button", { name: "Add media", exact: true }).first().click();
  await ui.getByLabel("Image or video URL").fill("https://example.com/image.png");
  await ui.getByRole("button", { name: "Import media", exact: true }).click();
  await expect(ui.getByRole("button", { name: "Remove test-image.png", exact: true })).toBeAttached();
  await ui.getByRole("radio", { name: "Save as Draft" }).click();
  await ui.getByRole("button", { name: /^Save draft$/i }).click();
  await expect(ui.getByText("Draft saved. Nothing will be published.")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.calls.find((call) => call.name === "commit_post_editor_session")?.args.mode))
    .toBe("draft");

  await page.goto(base + "/?slow-bridge&silent-context&no-defaults");
  await expect(createPost).toBeDisabled();
  await expect.poll(() => page.evaluate(() => typeof window.resumeBridge)).toBe("function");
  await page.evaluate(() => window.resumeBridge());
  await expect(createPost).toBeEnabled();
  await ui.getByRole("button", { name: /16:30/ }).click();
  await ui.getByRole("button", { name: "Draft for this slot" }).click();
  await expect(ui.getByLabel("Message", { exact: true })).toBeVisible();
  await ui.getByRole("radio", { name: "Save as Draft" }).click();
  await expect(ui.getByRole("button", { name: /^Save draft$/i })).toBeDisabled();
  await ui.getByTestId("account-toggle-x-x").click();
  await expect(ui.getByRole("button", { name: /^Save draft$/i })).toBeEnabled();
  await ui.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(createPost).toBeVisible();

  await page.goto(base + "/?no-accounts");
  await createPost.click();
  const postText = ui.getByLabel("Message", { exact: true });
  await postText.fill("Keep writing while connecting an account.");
  await ui.getByRole("radio", { name: "Save as Draft" }).click();
  await expect(ui.getByRole("button", { name: /^Save draft$/i })).toBeDisabled();
  await ui.getByRole("button", { name: "Connect an account", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.links.at(-1)?.url))
    .toBe("https://app.simplepost.social/accounts?onboarding=connect");
  await expect(postText).toHaveValue("Keep writing while connecting an account.");

  // Closing an editor opened through the dedicated entrypoint also returns to the workspace.
  await page.goto(`${base}/?editor&editor-video`);
  await ui.getByRole("button", { name: "Create post", exact: true }).click();
  await playPreviewVideo();
  await ui.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await page.goto(`${base}/?review`);
  await expect(ui.getByRole("tab")).toHaveCount(2);
  await expect(ui.locator("simple-post-preview")).toContainText("Scheduled review content");
  await playPreviewVideo();
  await ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true }).click();
  await expect(ui.getByRole("tab", { name: "Preview LinkedIn for Test linkedin", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(ui.locator("simple-post-preview")).toHaveCount(1);
  await expect(ui.locator("simple-post-preview")).toContainText("Scheduled review content");
  await page.goto(`${base}/?legacy-schedule&week`);
  await expect(ui.getByRole("heading", { name: "Sep 28 – Oct 4, 2026" })).toBeVisible();
  await ui.getByRole("button", { name: "Next week", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.calls.filter((c) => c.name === "get_schedule").length)).toBe(1);
  await ui.getByRole("radio", { name: "Month view", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.calls.at(-1)?.args.view)).toBe("month");
  await expect(ui.getByRole("button", { name: "Expand", exact: true })).toBeVisible();
  for (const mode of ["", "&legacy-schedule"]) {
    if (mode) await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${base}/?team-calendar${mode}`);
    const picker = ui.getByRole("combobox", { name: "Workspace", exact: true });
    await expect(picker).toHaveValue("");
    await picker.selectOption("launch-team");
    await expect(picker).toHaveValue("launch-team");
    await ui.getByRole("button", { name: "Connected accounts", exact: true }).click();
    await expect(ui.getByText("Launch Studio LinkedIn", { exact: true })).toBeVisible();

    await ui.getByRole("button", { name: "New draft", exact: true }).click();
    await expect(ui.getByLabel("Title", { exact: true })).toHaveCount(0);
    await ui.getByRole("button", { name: /^Schedule ·/ }).click();
    await ui.getByPlaceholder("YYYY-MM-DD").fill("2099-09-29");
    await ui.getByPlaceholder("YYYY-MM-DD").press("Enter");
    await ui.getByLabel("Time", { exact: true }).fill("17:00");
    await ui.getByLabel("Time", { exact: true }).press("Escape");
    await ui.getByLabel("Message", { exact: true }).fill("The launch is ready.");
    await ui.getByRole("checkbox", { name: "LinkedIn · Launch Studio LinkedIn", exact: true }).check();
    await ui.getByRole("checkbox", { name: "LinkedIn · Launch News", exact: true }).check();
    await ui.getByRole("checkbox", { name: "TikTok · Launch Studio TikTok", exact: true }).check();
    await ui.locator('select[name="audience:team-tiktok"]').selectOption("SELF_ONLY");
    await ui.getByRole("checkbox", { name: "YouTube · Launch Studio YouTube", exact: true }).check();
    await ui.locator('input[name="title:team-youtube"]').fill("Launch day");
    await ui.getByRole("button", { name: /^Save draft$/i }).click();
    const post = ui.getByRole("region", { name: "The launch is ready.", exact: true });
    await post.getByRole("button", { name: "Submit for review", exact: true }).click();
    await expect(post.getByText(/In review ·/)).toBeVisible();
    await post.getByRole("button", { name: "Approve", exact: true }).click();
    // Approving a timed workspace post schedules it in the same command.
    await expect(post.getByText(/Approved ·/)).toBeVisible();
    await expect(post.getByRole("button", { name: "Schedule", exact: true })).toHaveCount(0);
    const actions = await page.evaluate(() => window.calls.filter((call) => call.name === "update_workspace_post"));
    assert.deepEqual(
      actions.map(({ args }) => [args.workspaceId, args.command.action]),
      [
        ["launch-team", "createPost"],
        ["launch-team", "submit"],
        ["launch-team", "decide"],
      ],
    );
    assert.equal(actions[2].args.command.outcome, "approved");
    assert.equal(actions[0].args.command.plannedAt, "2099-09-29T15:00:00.000Z");
    assert.deepEqual(
      Object.fromEntries(actions[0].args.command.variants.map(({ accountId, options }) => [accountId, options])),
      {
        "team-linkedin": { visibility: "PUBLIC" },
        "team-linkedin-second": { visibility: "PUBLIC" },
        "team-tiktok": { privacyLevel: "SELF_ONLY" },
        "team-youtube": { title: "Launch day" },
      },
    );

    await picker.selectOption("");
    await expect(picker).toHaveValue("");
    await expect(ui.getByText("The launch is ready.", { exact: true })).toHaveCount(0);
    if (!mode) {
      await picker.selectOption("launch-team");
      await expect(picker).toHaveValue("launch-team");
      await page.evaluate(() => window.openPersonalEditor());
      await expect
        .poll(() =>
          page.evaluate(() => window.calls.find((call) => call.name === "start_post_editor_session")?.args.postId),
        )
        .toBe("personal-entry");
      await expect(ui.getByLabel("Message", { exact: true })).toHaveValue("Personal editor draft");
      await expect(picker).toHaveCount(0);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/?legacy-schedule&week&locale=ar-EG`);
  await expect(ui.locator("html")).toHaveAttribute("lang", "ar");
  await expect(ui.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(ui.getByRole("button", { name: "اليوم", exact: true })).toBeVisible();
  await expect(ui.getByText("Europe/Berlin", { exact: true })).toBeVisible();
  await expect(
    ui.getByText("A little behind the scenes from today’s launch.", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await setWidgetLocale("ja-JP");
  await expect(ui.locator("html")).toHaveAttribute("lang", "ja");
  await expect(ui.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(ui.getByRole("button", { name: "今日", exact: true })).toBeVisible();
  await expect(ui.getByText("Europe/Berlin", { exact: true })).toBeVisible();
  assert.deepEqual([...requestedLocales].sort(), ["ar", "ja"]);
  await page.goto(`${base}/?clipboard`);
  await ui.getByRole("button", { name: "Create post" }).click();
  await ui.getByTestId("account-toggle-linkedin-linkedin").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.find((call) => call.name === "update_simplepost_settings" && call.args.set.defaultAccountIds)
            ?.args.set.defaultAccountIds,
      ),
    )
    .toEqual(["x"]);
  await ui.getByLabel("Message", { exact: true }).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "clipboard.png", { type: "image/png" }),
    );
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => window.calls.find((call) => call.name === "upload_media" && call.args.file)?.args.file.file_id,
      ),
    )
    .toBe("clipboard.png");

  await page.goto(`${base}/?image-fitting`);
  await ui.getByRole("button", { name: "Create post" }).click();
  await expect(ui.getByText("An earlier launch post.", { exact: true })).toBeVisible();
  await expect(ui.getByText(/The quoted post is not on LinkedIn\./)).toBeVisible();
  await ui.getByRole("button", { name: "Remove quoted post" }).click();
  await expect(ui.getByText("An earlier launch post.", { exact: true })).toHaveCount(0);
  await expect(ui.getByRole("button", { name: "Fit images…" })).toHaveCount(0);
  await expect(ui.getByLabel("Image fitting")).toHaveCount(0);
  await ui.getByRole("button", { name: "Add media", exact: true }).click();
  await ui.getByLabel("Image or video URL").fill("https://example.com/image.png");
  await ui.getByRole("button", { name: "Import media", exact: true }).click();
  await ui.getByRole("button", { name: "Fit images…" }).click();
  const fittingDialog = ui.getByRole("dialog", { name: "Fit images for your platforms" });
  await expect(fittingDialog).toBeVisible();
  await expect(fittingDialog.getByRole("button", { name: "Use these images" })).toBeDisabled();
  await fittingDialog.getByRole("radio", { name: /Crop to fit/ }).check();
  await fittingDialog.getByRole("button", { name: "Generate preview" }).click();
  await expect(fittingDialog.getByRole("img", { name: /^Original/ })).toHaveAttribute("src", /test-image.png$/);
  await expect(fittingDialog.getByRole("img", { name: /^Fitted/ })).toHaveAttribute("src", /fitted=1$/);
  assert.equal(await page.evaluate(() => window.calls.find((call) => call.args.imageFit)?.args.imageFit), "crop");
  await expect(ui.locator('img[alt="test-image.png"]').first()).toHaveAttribute("src", /test-image.png$/);
  await fittingDialog.getByRole("button", { name: "Use these images" }).click();
  await expect(fittingDialog).toHaveCount(0);
  await expect(ui.locator('img[alt="test-image.png"]').first()).toHaveAttribute("src", /fitted=1$/);
  await expect(ui.getByRole("button", { name: "Fit images…" })).toHaveCount(0);

  await ui.getByRole("switch", { name: "Auto-repost" }).click();
  await expect(ui.getByRole("switch", { name: "Auto-repost" })).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.filter((call) => call.name === "update_post_editor_session").at(-1)?.args.content.repost.enabled,
      ),
    )
    .toBe(true);
  await ui.getByRole("radio", { name: "Schedule for Later" }).click();
  await ui.getByRole("button", { name: /Schedule for next slot/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.filter((call) => call.name === "update_post_editor_session").at(-1)?.args.content
            .plannedSchedule,
      ),
    )
    .toMatchObject({ localTime: "2099-01-03T09:30", timeZone: "Europe/Berlin" });

  await page.goto(`${base}/?section-parity`);
  await ui.getByRole("button", { name: "Analytics", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Analytics Dashboard" })).toBeVisible();
  await expect(ui.getByText("No published posts in this period.")).toBeVisible();
  await ui.getByRole("combobox", { name: "Period" }).click();
  await ui.getByRole("option", { name: "Custom range" }).click();
  await expect(ui.getByText("Pick a start and end date for the custom range.")).toBeVisible();
  await ui.getByLabel("From", { exact: true }).fill("2026-09-01");
  await ui.getByLabel("To", { exact: true }).fill("2026-09-29");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.find((call) => call.name === "get_analytics_summary" && call.args.period === "custom")?.args
            .from,
      ),
    )
    .toBe("2026-09-01");

  await ui.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(ui.getByText("Personal comment")).toBeVisible();
  await ui.getByRole("button", { name: "Unanswered" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.calls.some((call) => call.name === "list_inbox_items" && call.args.needsReply && !call.args.workspaceId),
      ),
    )
    .toBe(true);
  await ui.getByRole("button", { name: "Reply", exact: true }).click();
  await ui.locator("textarea").fill("Thanks from SimplePost");
  await ui.getByRole("button", { name: "Reply and next" }).click();
  await expect
    .poll(() => page.evaluate(() => window.calls.find((call) => call.name === "reply_to_inbox_item")?.args.body))
    .toBe("Thanks from SimplePost");

  await ui.getByRole("button", { name: "Switch workspace: Personal Workspace" }).click();
  await ui.getByRole("menuitem", { name: "Launch Studio", exact: true }).click();
  await expect(ui.getByText("Team comment")).toBeVisible();
  await expect(ui.getByText("Personal comment")).toHaveCount(0);
  await ui.getByRole("button", { name: "Analytics", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.find((call) => call.name === "get_analytics_summary" && call.args.workspaceId === "launch-team")
            ?.args.workspaceId,
      ),
    )
    .toBe("launch-team");
  await ui.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(ui.getByText("Launch Studio LinkedIn", { exact: true })).toBeVisible();
  await expect(ui.getByText("Test x", { exact: true })).toHaveCount(0);

  await ui.getByRole("link", { name: "Settings for Launch Studio" }).click();
  await expect(ui.getByRole("heading", { name: "Workspace settings" })).toBeVisible();
  await expect(ui.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
  await expect(ui.getByText("editor@example.test")).toBeVisible();
  await ui.getByRole("button", { name: "Back to posts", exact: true }).click();
  await expect(ui.getByRole("tab", { name: /Needs Review/ })).toBeVisible();
  await ui.getByRole("button", { name: "Create post", exact: true }).click();
  await ui.getByLabel("Message", { exact: true }).fill("Parity test draft");
  // Like the web composer, a team draft needs a destination before it can be saved.
  await expect(ui.getByRole("button", { name: "Save draft", exact: true })).toBeDisabled();
  await ui.getByRole("button", { name: "LinkedIn: Launch Studio LinkedIn (launchstudio)", exact: true }).click();
  await ui.getByLabel("Attach an existing file").selectOption("private-image");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.calls.some(
          (call) =>
            call.name === "read_workspace_file" && call.args.workspaceId === "launch-team" && call.args.offset === 0,
        ),
      ),
    )
    .toBe(true);
  await expect(ui.locator('img[src^="blob:"]').first()).toBeVisible();

  await ui.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.calls.find(
            (call) => call.name === "update_workspace_post" && call.args.command.action === "createPost",
          )?.args.workspaceId,
      ),
    )
    .toBe("launch-team");

  await expect(ui.getByText("Parity test draft", { exact: true }).first()).toBeVisible();

  await page.goto(`${base}/?section-parity&readonly`);
  await ui.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(ui.getByText("Personal comment")).toBeVisible();
  await expect(ui.getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
  await expect(ui.getByRole("button", { name: "Refresh inbox" })).toBeDisabled();

  await page.goto(`${base}/?video-access`);
  await ui.getByRole("button", { name: "Create video", exact: true }).click();
  await expect(ui.getByRole("button", { name: "Choose photos", exact: true })).toBeVisible();
  await ui.getByRole("button", { name: "Back to workspace" }).click();
  await expect(ui.getByRole("button", { name: "Create video", exact: true })).toBeVisible();

  await page.goto(`${base}/?launch-video`);
  await expect(ui.getByRole("button", { name: "Choose photos", exact: true })).toBeVisible();

  await page.goto(`${base}/?photo-video&clipboard&slow-preview-assets`);
  await expect(ui.getByRole("heading", { name: "Parallax trip", exact: true })).toBeVisible();
  await expect(ui.locator(".sv-monitor").getByRole("status")).toHaveText("Preparing photo previews…");
  const schedule = ui.getByRole("button", { name: "Schedule", exact: true });
  await expect(schedule).toBeEnabled();
  await page.evaluate(() => window.releasePhotoPreviews());
  await expect(ui.getByRole("img", { name: "Live shot preview" })).toBeVisible();
  await expect
    .poll(() => ui.locator(".sv-timeline img").evaluateAll((images) => images.map((image) => image.naturalWidth)))
    .toEqual([96, 96]);
  await ui.getByRole("button", { name: "Full cut", exact: true }).click();
  await expect(ui.getByText("Ready to play", { exact: true })).toBeVisible({ timeout: 30_000 });
  await ui.getByRole("button", { name: "Shot", exact: true }).click();
  await expect(ui.getByRole("img", { name: "Live shot preview" })).toBeVisible();

  await ui.getByRole("button", { name: "Camera motion", exact: true }).click();
  await expect(ui.getByLabel("Parallax direction")).toHaveValue("right");
  await expect
    .poll(() => page.evaluate(() => window.calls.filter(({ name }) => name === "read_photo_video_asset").length))
    .toBe(4);
  await ui.getByLabel("Parallax direction").selectOption("left");
  await ui.getByRole("button", { name: "Text overlay", exact: true }).click();
  await expect(ui.getByRole("button", { name: "Camera motion", exact: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await ui.getByRole("textbox", { name: "Text overlay", exact: true }).fill("Two photos in one video");
  await ui.getByLabel("Text style").selectOption("title");
  for (const track of ["music", "voiceover"]) {
    await ui.getByRole("button", { name: track === "music" ? "Music" : "Voiceover", exact: true }).click();
    await ui.getByLabel(`Upload ${track}`).setInputFiles({
      name: `${track}.wav`,
      mimeType: "audio/wav",
      buffer: Buffer.from("RIFF0000WAVEdata"),
    });
    await expect(ui.getByText(`${track}.wav`, { exact: true })).toBeVisible();
  }
  await expect(ui.getByText("Generate AI voiceover", { exact: true })).toHaveCount(0);
  const uploadedAudio = await page.evaluate(() =>
    window.calls.filter(({ name }) => name === "prepare_photo_video_upload").map(({ args }) => args.file?.file_id),
  );
  assert.deepEqual(uploadedAudio, ["music.wav", "voiceover.wav"]);
  await schedule.click();
  await expect
    .poll(() => page.evaluate(() => window.links.at(-1)?.url))
    .toContain("/schedule?fromVideo=df86122a-4f46-464b-af40-e834f88edb71&revision=1");
  await expect
    .poll(() =>
      page.evaluate(
        () => window.calls.find(({ name }) => name === "save_photo_video_editor")?.args.project.shots[0].direction,
      ),
    )
    .toBe("left");
  assert.equal(
    await page.evaluate(
      () => window.calls.find(({ name }) => name === "save_photo_video_editor")?.args.project.shots[0].captionStyle,
    ),
    "title",
  );
  const savedTrackUrls = await page.evaluate(() =>
    window.calls.find(({ name }) => name === "save_photo_video_editor")?.args.addedAudio.map(({ url }) => url),
  );
  assert.equal(savedTrackUrls?.length, 2);
  assert.deepEqual(
    savedTrackUrls.map((url) => new URL(url).pathname),
    ["/fixture-audio/music.wav", "/fixture-audio/voiceover.wav"],
  );
  await ui.getByRole("button", { name: "Export MP4", exact: true }).click();
  await expect(ui.getByRole("button", { name: "Download MP4", exact: true })).toBeVisible();
  await expect(schedule).toBeEnabled();
  assert.equal(await page.evaluate(() => window.calls.filter(({ name }) => name === "render_photo_video").length), 1);

  await page.goto(`${base}/?photo-video&paid-voiceover`);
  await ui.getByRole("button", { name: "Voiceover", exact: true }).click();
  await ui.getByText("Generate AI voiceover", { exact: true }).click();
  await expect(ui.getByText("Up to 90 minutes per calendar month.", { exact: false })).toBeVisible();
  await ui.getByRole("textbox", { name: "Script", exact: true }).fill("A sunny morning.");
  await ui.getByRole("combobox", { name: /^Voice/ }).selectOption("cedar");
  await ui.getByRole("button", { name: "Generate voiceover", exact: true }).click();
  await expect(ui.getByText("AI voiceover", { exact: true })).toBeVisible();
  await expect
    .poll(() => ui.locator('audio[aria-label="Voiceover source"]').evaluate((audio) => audio.duration))
    .toBe(0.25);
  await ui.getByRole("button", { name: "Full cut", exact: true }).click();
  await expect(ui.getByText("Ready to play", { exact: true })).toBeVisible({ timeout: 30_000 });
  await ui.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => window.calls.find(({ name }) => name === "save_photo_video_editor")?.args.project.voiceover?.assetId,
      ),
    )
    .toBe("generated-voiceover");
  const speech = await page.evaluate(
    () => window.calls.find(({ name }) => name === "generate_photo_video_voiceover")?.args.speech,
  );
  assert.deepEqual(speech, { text: "A sunny morning.", voice: "cedar" });

  await page.goto(`${base}/?video-access&clipboard&slow-photo-import&slow-preview-assets`);
  await ui.getByRole("button", { name: "Create video", exact: true }).click();
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2QAAAAASUVORK5CYII=",
    "base64",
  );
  await ui
    .getByLabel("Upload photos")
    .setInputFiles(["one.png", "two.png", "three.png"].map((name) => ({ name, mimeType: "image/png", buffer: png })));
  const previewStatus = ui.locator(".sv-monitor").getByRole("status");
  await expect(previewStatus).toHaveText("Importing photos…");
  await expect
    .poll(() => page.evaluate(() => window.calls.find(({ name }) => name === "create_photo_video")?.args.files?.length))
    .toBe(3);
  await page.evaluate(() => window.finishPhotoImport());
  await expect(ui.getByRole("heading", { name: "Parallax trip", exact: true })).toBeVisible();
  await expect(previewStatus).toHaveText("Preparing photo previews…");
  await page.evaluate(() => window.releasePhotoPreviews());
  await expect(ui.getByRole("img", { name: "Live shot preview" })).toBeVisible();

  assert.deepEqual(errors, []);
  console.log(
    "PASS extensions browser smoke: workspace switching, scoped Accounts, Analytics and Inbox, team settings, team draft through scheduled delivery, AM/PM labels across calendar views and legacy widget, workspace timezone independent of browser, sidebar startup errors/retry, missing and late launch data, calendar, selection chat, slot time, autosave, 11 platform tabs, keyboard navigation, preview and apply image fitting, video playback in editor and post preview, variant isolation, AI proposals, recovery, context removal, explicit review, narrow layout, onboarding, editor entrypoint.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
