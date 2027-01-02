from pathlib import Path
from playwright.sync_api import sync_playwright
days=[
('01.26','重庆','抵达重庆，吃老火锅','到店后就近选餐馆，晚上留白。'),
('01.27','重庆','老茶馆喝盖碗茶 → 长江索道 → 洪崖洞外景','茶馆待选。先核对索道乘坐方向、过江后的接驳和观景层。'),
('01.28','重庆 → 成都','两城换乘 → 春熙路 → 成都 IFS','换城日暂定。抵达后只逛一个片区。'),
('01.29','成都','成都大熊猫繁育研究基地','核对入园口和返程上车点，下午休息。'),
('01.30','成都周边','西岭雪山 · 半山戏雪','暂作玩雪首选。先核实往返时间和雪况，全天只留这一项。'),
('01.31','成都','自由活动','留给个人愿望或休息，集合时间和地点待定。'),
('02.01','成都','返程','返程日期暂定，留足退房和进站时间。')]
html="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>重庆成都 · 圆周旅迹路线草案</title><style>
@page {size:A4;margin:0}*{box-sizing:border-box}body{margin:0;padding:49px 52px;color:#183b38;font-family:'PingFang SC','Heiti SC',sans-serif;font-size:15px}
header{border-top:5px solid #146456;padding-top:18px;display:flex;justify-content:space-between;color:#146456;letter-spacing:2px;font-size:14px;font-weight:600}
h1{font-size:37px;margin:16px 0 7px;letter-spacing:1px}p{margin:0;color:#526969;line-height:1.6}
main{margin:23px 0 19px;border-top:1px solid #b3ccc5}
section{display:grid;grid-template-columns:145px 1fr;align-items:center;min-height:94px;border-bottom:1px solid #d8e3df}
strong{font-size:19px}small{display:block;font-size:14px;color:#146456;margin-top:5px}b{font-size:18px;display:block;margin-bottom:5px}i{font-style:normal;color:#b2552e;font-size:13px;padding-right:10px}
aside{padding:15px 19px;background:#eef5f1;border-left:4px solid #146456;font-size:14px;line-height:1.85}
aside b{font-size:16px}footer{margin-top:17px;font-size:13px;color:#546e67}
</style><header><span>圆周旅迹　/　路线草案</span><span>2027　冬季</span></header>
<h1>重庆 → 成都</h1><p>2027 年 1 月 26 日至 2 月 1 日左右　·　4 人　·　暂定 7 天 6 晚</p>
<p>重庆约 40%，吃好、少爬坡。成都约 60%，留一天玩雪、一天自由活动。</p><main>"""
for i,(date,city,title,desc) in enumerate(days,1):
 html+=f'<section><div><strong><i>D{i}</i>{date}</strong><small>{city}</small></div><div><b>{title}</b><p>{desc}</p></div></section>'
html+='''</main><aside><b>单独收藏，不加入每日主线</b>
玩雪替代方案　成都热雪奇迹（都江堰），与西岭雪山二选一，待确认。<br>
个人候选　都江堰水利工程、武侯祠、下浩里或宽窄巷子，待本人确认。</aside>
<footer>每日顺序供地图排线使用。交通、酒店及预订尚未确定，以四人共享行程为准。</footer></html>'''
with sync_playwright() as w:
 b=w.chromium.launch(channel='chrome',headless=True)
 page=b.new_page()
 page.set_content(html)
 page.pdf(path='output/pdf/重庆成都-圆周旅迹路线草案.pdf',format='A4',print_background=True)
 b.close()
