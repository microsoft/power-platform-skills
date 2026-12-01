/*!
 * Copyright (C) Microsoft Corporation. All rights reserved.
 * Vendored build of the Maker SDK (v2). Generated — do not edit by hand;
 * rebuild via scripts/_vendor-build/build.js --v2.
 */
(function(){
  var noop=function(){};
  if(typeof globalThis.window==="undefined"){
    globalThis.window={
      addEventListener:noop,removeEventListener:noop,dispatchEvent:noop,
      location:{href:"https://localhost/",origin:"https://localhost",protocol:"https:",host:"localhost",hostname:"localhost",pathname:"/",search:"",hash:""},
      navigator:{userAgent:"node",language:"en-US",languages:["en-US"]},
      localStorage:{getItem:function(){return null;},setItem:noop,removeItem:noop,clear:noop,key:function(){return null;},length:0},
      sessionStorage:{getItem:function(){return null;},setItem:noop,removeItem:noop,clear:noop,key:function(){return null;},length:0},
      matchMedia:function(){return {matches:false,addEventListener:noop,removeEventListener:noop,addListener:noop,removeListener:noop};},
      requestAnimationFrame:function(cb){return setTimeout(cb,0);},cancelAnimationFrame:function(id){clearTimeout(id);},
      setTimeout:setTimeout,clearTimeout:clearTimeout,setInterval:setInterval,clearInterval:clearInterval,console:console
    };
  }
  globalThis.self=globalThis.self||globalThis.window;
  globalThis.navigator=globalThis.navigator||globalThis.window.navigator;
  var elStub={style:{},setAttribute:noop,getAttribute:function(){return null;},removeAttribute:noop,appendChild:noop,removeChild:noop,addEventListener:noop,removeEventListener:noop,classList:{add:noop,remove:noop,toggle:noop,contains:function(){return false;}}};
  if(typeof globalThis.window.document==="undefined"){
    globalThis.window.document={addEventListener:noop,removeEventListener:noop,createElement:function(){return Object.assign({},elStub);},documentElement:elStub,head:elStub,body:elStub,getElementsByTagName:function(){return [];},getElementById:function(){return null;},querySelector:function(){return null;},querySelectorAll:function(){return [];},cookie:""};
  }
  globalThis.document=globalThis.document||globalThis.window.document;
})();
var d=Object.create;var h=Object.defineProperty;var S=Object.getOwnPropertyDescriptor;var T=Object.getOwnPropertyNames;var g=Object.getPrototypeOf,P=Object.prototype.hasOwnProperty;var k=(e,t)=>{for(var r in t)h(e,r,{get:t[r],enumerable:!0})},u=(e,t,r,i)=>{if(t&&typeof t=="object"||typeof t=="function")for(let a of T(t))!P.call(e,a)&&a!==r&&h(e,a,{get:()=>t[a],enumerable:!(i=S(t,a))||i.enumerable});return e};var m=(e,t,r)=>(r=e!=null?d(g(e)):{},u(t||!e||!e.__esModule?h(r,"default",{value:e,enumerable:!0}):r,e)),x=e=>u(h({},"__esModule",{value:!0}),e);var F={};k(F,{NodeFileSystemStorage:()=>c,createNodeWorkspaceStorage:()=>A,loadNodeTypeScript:()=>E});module.exports=x(F);var y=require("crypto"),s=m(require("fs")),o=m(require("path")),l=require("./cds-maker-sdk.v2.core.cjs");var v=new Set(["EPERM","EACCES","EBUSY","UNKNOWN"]),N=5,b=10;async function f(e){for(let t=1;;t+=1)try{return await e()}catch(r){if(!W(r,t))throw r;await new Promise(i=>setTimeout(i,b*t))}}function W(e,t){let r=e.code;return t<N&&!!r&&v.has(r)}async function w(e){let t;try{t=await s.promises.lstat(e)}catch{return}if(t.isSymbolicLink()){try{await s.promises.unlink(e)}catch{await s.promises.rmdir(e)}return}if(!t.isDirectory()){await s.promises.unlink(e);return}for(let r of await s.promises.readdir(e))await w(o.join(e,r));await s.promises.rmdir(e)}var c=class{constructor(t){this.root=t}getRoot(){return this.root}pathFor(t,r=!0){return this.assertWithinRoot(o.join(this.root,...t),r)}realPathThroughNearestAncestor(t){let r=t,i=[];for(;!s.existsSync(r);){i.unshift(o.basename(r));let a=o.dirname(r);if(a===r)return o.resolve(t);r=a}return o.resolve(s.realpathSync(r),...i)}assertWithinRoot(t,r){let i=o.resolve(this.root),a=o.resolve(t);if(a!==i&&!a.startsWith(i+o.sep))throw new l.PathTraversalError(t,this.root);let n=this.realPathThroughNearestAncestor(i),p=r?this.realPathThroughNearestAncestor(a):o.resolve(this.realPathThroughNearestAncestor(o.dirname(a)),o.basename(a));if(p!==n&&!p.startsWith(n+o.sep))throw new l.PathTraversalError(t,this.root);return a}async readText(t){let r=this.pathFor(t);if(!s.existsSync(r))return null;try{return await f(()=>s.promises.readFile(r,"utf8"))}catch(i){if(i.code==="ENOENT")return null;throw i}}async writeTextAtomic(t,r){let i=this.pathFor(t),a=o.dirname(i);await s.promises.mkdir(a,{recursive:!0});let n=o.join(a,`.${o.basename(i)}.${Date.now()}.${(0,y.randomBytes)(16).toString("hex")}.tmp`);try{await s.promises.writeFile(n,r,"utf8"),await f(()=>s.promises.rename(n,i))}catch(p){try{s.existsSync(n)&&await s.promises.unlink(n)}catch{}throw p}}async deleteFile(t){let r=this.pathFor(t);s.existsSync(r)&&await s.promises.unlink(r)}async replaceTextIf(t,r,i){return await this.readText(t)!==r?!1:(await this.writeTextAtomic(t,i),!0)}async deleteByPrefix(t){await w(this.pathFor(t,!1))}async ensureContainer(t){await s.promises.mkdir(this.pathFor(t),{recursive:!0})}async exists(t){return s.existsSync(this.pathFor(t))}};function A(e){return new c(e)}async function E(){return await import("typescript")}0&&(module.exports={NodeFileSystemStorage,createNodeWorkspaceStorage,loadNodeTypeScript});
