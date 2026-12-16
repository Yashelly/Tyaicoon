# SPDX-License-Identifier: GPL-3.0-or-later
"""Silhouette-first industrial structures, placed in the normal building layer."""
import json
from math import cos, sin, tau, pi, hypot
from pathlib import Path
from shapely.geometry import Polygon

from .architecture import Model
from .scene_tiles import Frame


def _stack(m, height, radius):
    def width(t):
        return radius*(1-.44*t)
    # The alternating paint bands, collars and mouth share one vertical axis.
    for i in range(9):
        low, high = i/9, (i+1)/9
        m.cylinder((0,height*(low+high)*.5,0),width(high),width(low),height/9,
                   "#ae3831" if i%2==0 else "#dedad0",24)
    m.cylinder((0,-1.3,0),radius,radius*1.04,2.6,"#797571")
    for t in (.23,.49,.73,.96,.997):
        r=width(t)+(.48 if t<.97 else .18)
        m.cylinder((0,t*height,0),r,r,.36,"#544f4d")
    m.cylinder((0,height,0),width(1)*.84,width(1)*.84,.045,"#282529")


def _tower(m,h,r):
    # Open cooling shell with a dark inner rim and a ribbed hyperboloid.
    def pt(i,t,scale):
        angle=i*tau/32
        return (r*scale*cos(angle),h*t,r*scale*sin(angle))
    bands=[(.07,1),(.24,.84),(.46,.725),(.69,.66),(.86,.64),(1,.67)]
    for i in range(32):
        m.beam(pt(i,-.055,1),pt(i+1,.07,1),.43,"#574d45",5)
        m.beam(pt(i+1,-.055,1),pt(i,.07,1),.43,"#574d45",5)
        for j,((t0,r0),(t1,r1)) in enumerate(zip(bands,bands[1:])):
            a,b,c,d=pt(i,t0,r0),pt(i,t1,r1),pt(i+1,t1,r1),pt(i+1,t0,r0)
            m.mesh([a,b,c,d],[[0,1,2],[0,2,3]],["#81746c","#90827b","#786f68"][i%3])
            m.beam(a,b,.30,"#514947",5)
            if j in (0,2,4):
                m.beam(b,c,.32,"#4a4644",5)
        m.mesh([pt(i,1,.65),pt(i+1,1,.65),pt(i+1,.7,.62),pt(i,.7,.62)],
               [[0,1,2],[0,2,3]],"#3e3735")
    m.cylinder((0,h*.69,0),r*.65,r*.65,.2,"#211f20",32)


def _hall(m,polygon,h):
    from .landmark_next import _Surfaces, _sides
    from shapely.geometry.polygon import orient
    ring=list(orient(polygon,sign=1).exterior.coords)[:-1]
    wall=_Surfaces()
    for side in _sides(ring):
        wall.wall(side,0,1,-2,h,"#aea8a0")
        if side.length<12:
            continue
        n=round(side.length/7.5)
        for i in range(n):
            wall.wall(side,(i+.08)/n,(i+.93)/n,6,h-4,"#636c70",.12)
        for t in (.35,.57,.79,.935):
            wall.wall(side,0,1,h*t,h*t+.68,"#ddd9d2",.21)
    wall.roof(ring,h,"#a69b90")
    wall.finish(m)


def apply(scene,config_path,window):
    cfg=json.loads(Path(config_path).read_bytes())
    existing={m["target"] for m in scene.get("architecture",[])}
    hosts={f["id"]:f for f in scene["buildings"]["features"]}
    added=[]
    for row in cfg["stacks"]:
        key,kind=row["target"],row["kind"]
        if row["window"]!=window or key in existing:
            continue
        survey=row["survey"]
        if abs(survey["height"]-row["height"])>2:
            raise ValueError(f"Recheck source height {key}")
        origin=survey["center"]
        frame=Frame(origin)
        m=Model()
        h=row["height"]
        if kind=="chimney":
            if key in hosts:
                raise ValueError(f"Chimney now exists in upstream geometry {key}")
            r=sum(survey["bounds"][:2])/4
            points=[list(frame.unproject(r*cos(i*tau/20),r*sin(i*tau/20))) for i in range(20)]
            item=dict(type="Feature",id=key,geometry=dict(type="Polygon",coordinates=[points+[points[0]]]),
                      properties=dict(footprint_area_m2=round(pi*r*r,2),footprint_source=cfg["source"],
                        building_type="chimney",roof_shape="flat",floors=None,
                        activity=dict(addresses=[],premises=[],condition="unknown",use="industrial",
                                     useEvidence="Mapped stack",source=row["sources"][0]["url"])))
            scene["buildings"]["features"].append(item)
            _stack(m,h,r)
        else:
            item=hosts[key]
            if item["properties"].get("roof_plan"):
                raise ValueError(f"Protected roof {key}")
            poly=Polygon([frame.project(*pt) for pt in item["geometry"]["coordinates"][0]])
            if hypot(poly.centroid.x,poly.centroid.y)>4:
                raise ValueError(f"Survey no longer aligned {key}")
            if kind=="cooling_tower":
                _tower(m,h,(poly.area/pi)**.5)
            else:
                _hall(m,poly,h)
        props=item["properties"]
        props.update(name=row["name"],height_status="Derived",height_m=h,height_source=cfg["source"],
                     height_method="Municipal 3D vertical span, cross-checked against the mapped structure",
                     buildingLight={"profile":"dark"},roof_shape="flat")
        props.pop("fabric",None)
        props["finish"]=dict(props.get("finish",{}),wall_color="#ba8278" if kind=="chimney" else "#837973")
        scene.setdefault("architecture",[]).append(dict(target=key,origin=origin,name=row["name"],parts=m.parts,
              sources=row["sources"], evidence="Surveyed envelope. Estimated profiles, colours and structural details."))
        added.append(key)
    return added
