from pathlib import Path
from playwright.sync_api import sync_playwright
import datetime,subprocess
root=Path("output/pdf")
dest=root/'重庆成都-圆周旅迹路线草案.pdf'
days=[
('重庆市','抵达后在解放碑附近吃老火锅。小面、豌杂面和豆花饭就近选店。',[
('山城巷传统风貌区','重庆市渝中区','可去','B0FFK7WOXJ'),
('解放碑步行街','重庆市渝中区','可去','B0FFG33I2E'),
('魁星楼','重庆市渝中区','可去','B00170COA9')]),
('重庆市','索道暂按南岸往渝中区排。只看洪崖洞外景，茶馆就近选，减少爬坡。',[
('龙门浩老街','重庆市南岸区','可去','B0FFJ0756U'),
('下浩里','重庆市南岸区','个人候选','B0FFHS7UNC'),
('重庆长江索道南站','重庆市南岸区','必去 · 上站','B0IA36ACTW'),
('重庆长江索道北站','重庆市渝中区','必去 · 下站','B0FFKC768W'),
('洪崖洞民俗风貌区','重庆市渝中区','必去','B001707YVG')]),
('重庆市 → 成都市','换城后只逛春熙路片区。锦江剧场用于定位悦来茶园，演出待核。',[
('春熙路步行街','成都市锦江区','必去','B001C8RQLM'),
('成都IFS购物中心','成都市锦江区','必去','B0MRAUZOLT'),
('锦江剧场','成都市锦江区华兴正街54号','可去','B001C7UMVF')]),
('成都市','回城后按体力选一两处。',[
('成都大熊猫繁育研究基地','成都市成华区熊猫大道1375号','必去','B001C7WE5S'),
('成都博物馆(东门)','成都市青羊区','可去','B0FFH6WLE4'),
('祠堂街','成都市青羊区','可去','B0FFH6JKJ8'),
('鹤鸣茶社','成都市青羊区人民公园内','可去','B0FFH4YYGC')]),
('成都市大邑县','半山戏雪，全天只安排一处。',[
('西岭雪山滑雪场','成都市大邑县','必去 · 首选','B001C7U51S')]),
('成都市','自由活动。只选一个片区，或全天休息。',[
('成都武侯祠博物馆(南门)','成都市武侯区','个人候选','B001C80IRJ'),
('锦里古街','成都市武侯区','可去','B0FFFD3P2C')]),
('成都市','返程，车站和车次待定。',[])]
extra=[
('重庆市 · 渝中区','可替换第 1 天的步行路线。大礼堂只看外观，时间紧就删去李子坝。',[
('李子坝单轨穿楼观景平台','重庆市渝中区','绕行可选','B0FFLH5QFT'),
('重庆中国三峡博物馆','重庆市渝中区人民路236号','绕行可选','B001709RVF'),
('重庆市人民大礼堂','重庆市渝中区','绕行可选','B00170BPJJ')]),
('重庆市 · 江北城','隔江看夜景，需另过江，与第 2 天近看外景的方案择一。',[
('重庆大剧院','重庆市江北城文华街东路2号','替代视角','B0017876A0')]),
('成都市 · 青羊区','可接第 4 天公园附近，或单独放在自由日。',[
('宽窄巷子景区','成都市青羊区','个人候选','B001C7YCM4'),
('小通巷','成都市青羊区','可去','B001C7X1YR')]),
('成都市 · 玉林片区','第 6 天替换路线。博物馆和创意园仅用于定位玉林四巷、玉洁巷。',[
('玉林综合市场','成都市武侯区','可去','B001C7TH9F'),
('玉林·虫林自然博物馆','成都市武侯区玉林四巷3号附1号','街巷定位','B0LGMHF0Z6'),
('玉林西路商圈','成都市武侯区','可去','B0JR3CD5ML'),
('芳华街','成都市武侯区','可去','B0FFH6JIEN'),
('院子文化创意园','成都市武侯区玉洁巷3号','街巷定位','B0FFJBH0RR')]),
('成都市 · 都江堰市','室内雪场可替换第 5 天的户外雪山。水利工程是个人候选，单独评估。',[
('成都热雪奇迹','成都市都江堰市至臻路37号','玩雪替代','B0GDLZHH7V'),
('都江堰景区','成都市都江堰市','个人候选','B001C06PA9')]),
('重庆市 · 武隆区','单独留整天才考虑，市区路线不经过这里。',[
('重庆武隆天生三桥风景区','重庆市武隆区','远郊备选','B00170I6E1')])]
html="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>重庆成都｜七日行程与可选地点</title><style>
@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;font:15px/1.5 'PingFang SC',sans-serif;color:#173936}article{padding:37px 50px 0;break-after:page}article:last-child{break-after:auto}header{border-top:5px solid #156355;padding-top:10px;color:#156355;font-weight:600;letter-spacing:2px;font-size:13px}h1{font-size:30px;margin:5px 0}section{margin-top:7px;border-top:1px solid #cdded9;padding-top:5px}h2{margin:0 0 3px;font-size:17px;color:#156355}a{color:inherit;text-decoration:none;display:inline-block;border-bottom:1px dotted #a0bcb6;font-weight:600}div{line-height:23px}span{margin-left:12px;color:#526869;font-size:14px}b{font-size:13px;margin-left:12px;color:#975025}p{font-size:14px;color:#556868;margin:3px 0 0}footer{font-size:13px;color:#156355;margin-top:15px;background:#edf5f1;padding:10px 12px}article+article section{margin-top:15px;padding-top:10px}article+article div{line-height:27px}</style>"""
for k,data in enumerate([days,extra]):
 title=['重庆成都七日行程','重庆成都可选地点'][k]
 desc=['2027 年 1 月 26 日至 2 月 1 日｜按天导入，保留可去点供筛选。','单独收藏，按需加入已有行程。以下分组不代表新的旅行日。'][k]
 html+=f'<article><header>圆周旅迹　 /　 {["每日路线","备选地点"][k]}　　 0{k+1} / 02</header><h1>{title}</h1><p>{desc}</p>'
 txt=[title,desc]
 for j,(city,note,points) in enumerate(data):
  d=datetime.date(2027,1,26)+datetime.timedelta(days=j)
  head=city if k else f'第{j+1}天　{d.year}年{d.month}月{d.day}日　{city}'
  html+='<section><h2>'+head+'</h2>'
  txt+=['',head]
  for place,addr,kind,code in points:
   html+=f'<div><a href="https://www.amap.com/place/{code}">{place}</a><span>{addr}</span><b>{kind}</b></div>'
   txt.append(f'{place}（{addr}）【{kind}】')
  html+=f'<p>{note}</p></section>'
  txt.append('备注：'+note)
 html+='<footer>'+['点地点名可打开高德。第 2 页为独立候选，避免全部串入当天路线。','只将选中的地点加回对应日期。个人候选须本人确认，街巷定位点无需入馆。'][k]+'</footer></article>'
 (root/['01-圆周旅迹-按天导入.txt','02-圆周旅迹-单独收藏.txt'][k]).write_text('\n'.join(txt)+'\n')
with sync_playwright() as w:
 b=w.chromium.launch(channel='chrome',headless=True)
 p=b.new_page();p.set_content(html);p.emulate_media(media='print')
 print(p.locator('article').evaluate_all('a=>a.map(e=>e.offsetHeight)'))
 p.pdf(path='tmp/pdfs/test.pdf',format='A4',print_background=True)
 b.close()
