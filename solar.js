'use strict';
// NOAA General Solar Position approximation, geometric horizon (no refraction).
// https://gml.noaa.gov/grad/solcalc/solareqns.PDF
const SkycastSolar={
 position(date=new Date()){
  const year=date.getUTCFullYear(),start=Date.UTC(year,0,1),days=(Date.UTC(year+1,0,1)-start)/86400000;
  const gamma=2*Math.PI/days*((date.getTime()-start)/86400000-.5);
  const eq=229.18*(.000075+.001868*Math.cos(gamma)-.032077*Math.sin(gamma)-.014615*Math.cos(2*gamma)-.040849*Math.sin(2*gamma));
  const decl=.006918-.399912*Math.cos(gamma)+.070257*Math.sin(gamma)-.006758*Math.cos(2*gamma)+.000907*Math.sin(2*gamma)-.002697*Math.cos(3*gamma)+.00148*Math.sin(3*gamma);
  const minutes=date.getUTCHours()*60+date.getUTCMinutes()+date.getUTCSeconds()/60;
  return {decl,longitude:((180-(minutes+eq)/4+180)%360+360)%360-180};
 },
 night(date=new Date()){
  const {decl,longitude}=this.position(date),r=Math.PI/180,pole=decl>=0?-85.05112878:85.05112878,ring=[[-180,pole]];
  // Sample the zero-solar-elevation contour. The opposite pole closes the night region.
  for(let lon=-180;lon<=180;lon+=.5){const lat=Math.atan(-Math.cos(decl)*Math.cos((lon-longitude)*r)/(Math.sin(decl)||1e-12))/r;ring.push([lon,Math.max(-85.05112878,Math.min(85.05112878,lat))]);}
  ring.push([180,pole],[-180,pole]);
  return {type:'FeatureCollection',features:[{type:'Feature',properties:{utc:date.toISOString()},geometry:{type:'Polygon',coordinates:[ring]}}]};
 }
};
