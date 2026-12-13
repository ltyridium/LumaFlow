use std::collections::HashMap;
use serde::{Deserialize, Serialize};
use crate::{eval::{Frame, expand_rgb565,quantize_rgb565,quantize_rgb4}, model::{Project,Rgb},protocol::*};

#[derive(Debug,Clone,Copy,PartialEq,Eq,Deserialize,Serialize,Default)]
#[serde(rename_all="kebab-case")]
pub enum OutputTarget {
    #[default] Dmx128,
    Dmx240,
    #[serde(rename="tlv-d8")] TlvD8,
    Rf433,
    BleState,
}

#[derive(Debug,Clone,Default,Deserialize,Serialize)]
pub struct Output {
    pub target: OutputTarget,
    pub source: Option<String>,
}

#[derive(Debug,Clone,Serialize)]
pub struct Wire {
    pub bytes: Vec<u8>,
    pub uuid: Option<String>,
}

impl Output {
    pub fn issues(&self, p:&Project) -> Vec<String> {
        use OutputTarget::*;
        if self.target==BleState {
            return self.sample_ids(p).err().into_iter().collect()
        }
        let mut seen=HashMap::new();
        let mut issues=Vec::new();
        let legacy=matches!(self.target,TlvD8|Rf433);
        for f in &p.fixtures {
            let channel=if legacy {f.legacy_channel.map(u16::from)} else {f.dmx_channel};
            let Some(ch)=channel else {issues.push(format!("{} 未映射通道",f.name));continue};
            if if legacy {ch>=10} else {ch%2!=0 || ch>=if self.target==Dmx128 {128} else {240}} {
                issues.push(format!("{} 通道 {} 越界或未对齐",f.name,ch));
            }
            if let Some(name)=seen.insert(ch,&f.name) {
                issues.push(format!("{name} 与 {} 通道 {ch} 冲突", f.name));
            }
        }
        issues
    }

    fn sample_ids(&self,p:&Project)->Result<Vec<String>,String>{
        let id=self.source.as_deref().ok_or("BLE v1 全场单色模式，请指定取样灯具或分组 (--ble-source)")?;
        if let Some(group)=id.strip_prefix("group:") {
            if let Some(g)=p.group(group).filter(|g|!g.fixture_ids.is_empty()) {
                return Ok(g.fixture_ids.clone())
            }
        } else if p.fixtures.iter().any(|f|f.id==id) {
            return Ok(vec![id.into()])
        }
        Err(format!("BLE 取样源无效或为空: {id}"))
    }

    fn sample(&self,p:&Project,f:&Frame)->Result<Rgb,String>{
        let ids=self.sample_ids(p)?;
        let mut colors=Vec::<(Rgb,usize)>::new();
        for id in ids {
            let rgb=f.display_rgb(&id).ok_or_else(|| format!("缺少灯具 {id}"))?;
            if let Some(entry)=colors.iter_mut().find(|e|e.0==rgb){entry.1+=1}
            else {colors.push((rgb,1))}
        }
        Ok(colors.iter().rev().max_by_key(|e|e.1).unwrap().0)
    }

    pub fn preview(&self,p:&Project,f:&mut Frame)->Result<(),String>{
        use OutputTarget::*;
        if self.target==BleState {
            let color=self.sample(p,f)?;
            for c in f.fixtures.values_mut(){ *c=color }
            // A single BLE sample replaces every fixture. Neither a native
            // blink nor a raw Legacy FN may gate that broadcast a second time.
            f.legacy_functions.clear();
            f.legacy_blink_dark.clear();
        } else {
            for (id, c) in &mut f.fixtures {
                *c=match self.target {
                    Dmx128|Dmx240 if f.legacy_blink_dark.get(id)==Some(&true) => Rgb::BLACK,
                    Dmx128|Dmx240=>expand_rgb565(quantize_rgb565(*c)),
                    _=>{let (r,g,b)=quantize_rgb4(*c);Rgb::new(17*r,17*g,17*b)}
                };
            }
        }
        Ok(())
    }

    pub fn encode(&self,p:&Project,f:&Frame,session:u16,seq:u16)->Result<Wire,String>{
        use OutputTarget::*;
        let bytes=match self.target {
            Dmx128|Dmx240=>encode_tlv_e4_dmx(&encode_dmx_rgb565_payload(p,f,if self.target==Dmx128 {128}else{240})).map_err(|e|e.to_string())?,
            TlvD8=>encode_tlv_d8_stream(&frame_to_legacy_10ch(p,f)),
            Rf433=>encode_rf433_ook_frame(&frame_to_legacy_10ch(p,f),RF433_DEFAULT_CHECKSUM_OFFSET).to_vec(),
            BleState=>{
                let rgb=self.sample(p,f)?;
                let word=BleStateWordV1{
                    effect:if rgb==Rgb::BLACK {BleBroadcastEffect::Off}else{BleBroadcastEffect::Solid},
                    group:0,r:rgb.r,g:rgb.g,b:rgb.b,w:0,input_brightness:100,session,sequence:seq
                };
                return Ok(Wire{bytes:word.encode_bytes().to_vec(),uuid:Some(word.to_mobile_uuid())})
            }
        };
        Ok(Wire{bytes,uuid:None})
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn explicit_source_and_patch(){
        let mut p=Project::empty("test");
        let mut f=crate::eval::evaluate(&p,0.,&Default::default()).unwrap();
        f.fixtures.insert("right".into(),Rgb::new(1,2,3));
        let mut o=Output{target:OutputTarget::BleState,source:None};
        assert!(o.encode(&p,&f,0,1).is_err());
        o.source=Some("right".into());
        assert_eq!(&o.encode(&p,&f,0,1).unwrap().bytes[4..7],&[1,2,3]);
        p.fixtures[1].dmx_channel=Some(0);
        assert_eq!(Output::default().issues(&p).len(),1);
        p.fixtures[1].dmx_channel=Some(128);
        assert_eq!(Output::default().issues(&p).len(),1);
    }
}
