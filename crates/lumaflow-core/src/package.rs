use std::io::{Read,Seek,Write};
use serde::{Deserialize,Serialize};
use sha2::{Sha256,Digest};
use zip::{ZipArchive,ZipWriter,write::SimpleFileOptions};
use crate::{model::Project, output::Output,validate::ensure_valid};

type Result<T> = std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;

#[derive(Debug,Clone,Copy,PartialEq,Serialize,Deserialize)]
#[serde(rename_all="lowercase")]
pub enum Mode {Full,Lite}

#[derive(Serialize,Deserialize)]
pub struct Manifest {
    pub version:u32,pub mode:Mode,pub output:Output,
    pub filename:Option<String>,pub sha256:Option<String>,
}

pub fn copy_hash(mut input:impl Read,mut out:impl Write)->Result<String>{
    let mut hash=Sha256::new();
    let mut buf=vec![0;128*1024];
    loop {
        let n=input.read(&mut buf)?;
        if n==0{break}
        hash.update(&buf[..n]);
        out.write_all(&buf[..n])?;
    }
    Ok(format!("{:x}",hash.finalize()))
}

fn filename(name:&str)->Result<String>{
    if name.is_empty() || name=="." || name==".." || name.contains(['/', '\\',':','\0']) {
        return Err("媒体文件名无效".into())
    }
    Ok(format!("media/{name}"))
}

pub fn export(out:impl Write+Seek,project:&Project,mode:Mode,output:Output,media:Option<&mut dyn Read>)->Result<()>{
    ensure_valid(project)?;
    let issues=output.issues(project);
    if !issues.is_empty(){return Err(issues.join(" / ").into())}
    let mut p=project.clone();
    let mut manifest=Manifest{version:1,mode,output,filename:None,sha256:None};
    let mut zip=ZipWriter::new(out);
    let opts=SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    if let Some(m)=&mut p.media {
        let name=m.path.rsplit(['/', '\\']).next().unwrap().to_owned();
        m.path=filename(&name)?;
        manifest.filename=Some(name);
        let reader=media.ok_or("需要关联媒体文件")?;
        let digest=if mode==Mode::Full{
            zip.start_file(&m.path,opts.large_file(true))?;
            copy_hash(reader,&mut zip)?
        }else{copy_hash(reader,std::io::sink())?};
        if m.sha256.as_ref().is_some_and(|v|v!=&digest){return Err("媒体 SHA-256 不匹配".into())}
        m.sha256=Some(digest.clone());
        manifest.sha256=Some(digest);
    }
    zip.start_file("manifest.json",opts)?;
    serde_json::to_writer(&mut zip,&manifest)?;
    zip.start_file("project.luma",opts)?;
    serde_json::to_writer(&mut zip,&p)?;
    zip.finish()?;
    Ok(())
}

pub fn load(input:impl Read+Seek,mut media:impl Write)->Result<(Manifest,Project)>{
    let mut zip=ZipArchive::new(input)?;
    let meta:Manifest=serde_json::from_reader(zip.by_name("manifest.json")?.take(65536))?;
    if meta.version!=1{return Err("不支持的演出包版本".into())}
    let p:Project=serde_json::from_reader(zip.by_name("project.luma")?.take(64*1024*1024))?;
    ensure_valid(&p)?;
    if let Some(m)=&p.media {
        let name=filename(meta.filename.as_deref().ok_or("缺少媒体名")?)?;
        let hash=meta.sha256.as_deref().ok_or("缺少媒体指纹")?;
        if name!=m.path || m.sha256!=meta.sha256 {return Err("媒体清单与工程不符".into())}
        if meta.mode==Mode::Full && copy_hash(zip.by_name(&name)?,&mut media)?!=hash{
            return Err("包内媒体 SHA-256 不匹配".into())
        }
    }
    Ok((meta,p))
}

#[test]
fn roundtrip(){
    use std::io::Cursor;
    let mut p=Project::empty("show");
    p.description="官方回放\nhttps://www.bilibili.com/video/BV1B4n4zGEuv".into();
    p.media=Some(crate::model::MediaRef{
        path:"D:/视频/演出.mp4".into(),duration_ms:None,sha256:None,
        energy:Some(serde_json::from_value(serde_json::json!({
            "cutoff_hz":150, "levels":[0,255,30,0]
        })).unwrap()),
    });
    for mode in [Mode::Full,Mode::Lite]{
        let mut data=Cursor::new(Vec::new());
        export(&mut data,&p,mode,Output::default(),Some(&mut &b"abc"[..])).unwrap();
        let mut media=vec![];
        let (manifest,loaded)=load(data,&mut media).unwrap();
        assert_eq!(loaded.description,p.description);
        let reference=loaded.media.unwrap();
        assert_eq!(reference.path,"media/演出.mp4");
        assert_eq!(reference.energy,p.media.as_ref().unwrap().energy);
        assert_eq!(manifest.sha256.unwrap(),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(media.len(),if mode==Mode::Full{3}else{0});
        assert_eq!(p.media.as_ref().unwrap().path,"D:/视频/演出.mp4");
    }
}
