5 rem uuid 00000000-0000-0000-0000-000000000000
10 rem scopr naval-air terminal for basic v2
12 rem change host and port for your own server
13 bu$="00000000-0000-0000-0000-000000000000"
14 h$="129.146.132.132":p=19832
20 rem keep net-lib.prg on the same disk in drive 8
25 rem lower-case source literals give uppercase petscii with petcat
30 if peek(49152)<>76 then load"net-lib.prg",8,1
35 if peek(49164)<>76 then load"net-lib.prg",8,1
40 sys 49152:if peek(51712)<>0 then 980
50 print chr$(142);:gosub 1000
150 poke 51714,0:rem tcp with length and crc
160 poke 51715,p-256*int(p/256):poke 51716,int(p/256)
170 poke 51719,len(h$)
180 for i=1 to len(h$):poke 51727+i,asc(mid$(h$,i,1)):next
190 a$="help for commands. quit to leave.":gosub 1300
200 lt=-9:s$="":pf$="":m$="new":goto 300
205 gosub 1460
206 gosub 1600
210 m$="":input "cmd";m$
220 a$=m$:gosub 800:m$=a$
230 if left$(m$,1)=" " then m$=mid$(m$,2):goto 230
240 if right$(m$,1)=" " then m$=left$(m$,len(m$)-1):goto 240
250 if m$="" then 205
252 if m$="e" then m$="engage"
254 if left$(m$,2)="e " then m$="engage"+mid$(m$,2)
260 if m$="quit" then gosub 1700:goto 1490
270 for i=1 to len(m$)
280 if mid$(m$,i,1)=":" then a$="colon is reserved":goto 965
290 next
300 nw=(m$="new" or m$="new defend" or m$="new attack")
303 hg=(m$="help" or m$="he" or m$="?")
305 if nw then gosub 1700:gosub 1800:if er<>0 then 205
307 if hg and s$="" then gosub 2200:goto 205
310 if s$="" and not nw then a$="type new to start":goto 965
315 if m$="new defend" then m$="new:defend"
317 if m$="new attack" or m$="new" then m$="new:attack"
320 q$=pf$+"scopr:"+m$:if not nw then q$=pf$+s$+":scopr:"+m$
325 bv=nw:if bv then q$=q$+":"+bu$
330 if len(q$)>126 then a$="order too long":goto 965
340 sys 49155:if peek(51712)<>0 then 950
370 gosub 700:if er<>0 then 950
375 if bv and r$="err:mode" then bv=0:q$=pf$+"scopr:"+m$:goto 370
380 if left$(r$,4)="err:" then a$=r$:gosub 1300:goto 960
480 for j=1 to len(r$):if mid$(r$,j,1)=":" then 510
490 next
500 goto 940
510 if j<>7 then 940
520 ns$=left$(r$,j-1):if s$<>"" and ns$<>s$ then 940
530 if mid$(r$,j,12)=":scopr:line:" then 600
540 if mid$(r$,j,11)=":scopr:end:" then 620
550 if mid$(r$,j,11)<>":scopr:err:" then 940
560 if mid$(r$,j+11)="missing" then s$="":pf$=""
570 a$=mid$(r$,j+7):gosub 1300:goto 960
600 s$=ns$:a$=mid$(r$,j+12):gosub 1300
610 q$=pf$+s$+":scopr:next":goto 370
620 s$=ns$:a$=mid$(r$,j+11):gosub 1300:goto 960
700 rem exchange one frame on an open connection
710 dt=ti-lt:if dt<0 then dt=dt+5184000
720 if dt<9 then 710
730 poke 51717,len(q$)
740 for i=1 to len(q$):poke 51967+i,asc(mid$(q$,i,1)):next
750 sys 49161:lt=ti:er=peek(51712):if er<>0 then return
755 bt=ti
760 dt=ti-bt:if dt<0 then dt=dt+5184000
765 if dt>600 then er=129:return
770 sys 49164:er=peek(51712):if er=1 then 760
775 if er<>0 then return
780 r$="":rl=peek(51718)
785 for i=1 to rl:r$=r$+chr$(peek(52223+i)):next
790 return
800 rem uppercase text and discard display controls
805 if a$="" then return
810 z$="":for k=1 to len(a$):b=asc(mid$(a$,k,1))
820 if b>=193 and b<=218 then b=b-128
830 if b>=97 and b<=122 then b=b-32
835 if b=124 then z$=z$+chr$(221):goto 860
840 if b<32 or b>95 then b=32
850 z$=z$+chr$(b)
860 next:a$=z$:return
940 a$="unexpected scopr reply":gosub 1300:goto 960
950 a$="scopr link error":gosub 1300
960 sys 49158:rs=0:if hg then gosub 2200
962 goto 205
965 gosub 1300:goto 205
980 print "uci required":end
1000 rem prepare petscii chart and fixed log area
1005 bd=peek(53280) and 15:bg=peek(53281) and 15:tc=peek(646)
1007 poke 53280,0:poke 53281,0
1010 dim tp$(9),ow$(2),en$(2),ev$(7),oc(2),ec(2)
1020 ho$=chr$(19):cy$=chr$(159):rd$=chr$(28):wh$=chr$(5)
1025 gr$=chr$(30):gy$=chr$(151):vl$=chr$(221):sb$=chr$(124)
1030 oc(0)=7:oc(1)=15:oc(2)=27:ec(0)=10:ec(1)=22:ec(2)=31
1040 for ix=1 to 39:sp$=sp$+" ":rt$=rt$+chr$(29):next
1045 for ix=1 to 22:dn$=dn$+chr$(17):next
1050 hd$="you s1    "+sb$+"you s2    "+sb$+"you s3    "
1060 for iy=0 to 9:read t1$,t2$,t3$
1070 t$=left$(t1$+sp$,12)+sb$+left$(t2$+sp$,12)
1075 t$=t$+sb$+left$(t3$+sp$,13)
1080 for ix=1 to 39:c$=mid$(t$,ix,1)
1085 if c$="#" then c$=gr$+chr$(166)
1090 if c$=sb$ then c$=gy$+vl$
1095 tp$(iy)=tp$(iy)+c$:next ix:next iy
1100 print chr$(147);:gosub 1150:return
1150 rem paint chart and visible contacts
1160 print ho$;cy$;"scopr / north atlantic"
1165 print "     s1          s2          s3"
1170 for iy=0 to 9:print tp$(iy):next
1175 print cy$;left$(sc$+sp$,39)
1180 print cy$;"you  ";rd$;"sim  ";gy$;"c/s sea   j/b/d air"
1190 for sx=0 to 2
1200 for iy=0 to 5:rp$=ho$+left$(dn$,iy+4)
1210 u$=mid$(ow$(sx),iy*3+1,3)
1212 if right$(u$,1)=" " then u$=left$(u$,2)
1215 if u$<>"" then print rp$;left$(rt$,oc(sx));cy$;u$;
1220 u$=mid$(en$(sx),iy+1,1)
1225 if u$<>"" and u$<>"-" then print rp$;left$(rt$,ec(sx));rd$;u$;
1230 next iy:next sx
1240 return
1300 rem collect the existing five-line sector radar
1310 if a$=hd$ then rs=1:return
1320 if rs>0 and len(a$)<>32 then rs=0
1330 if rs=1 then s1$=a$:rs=2:return
1340 if rs=2 then s2$=a$:rs=3:return
1350 if rs=3 then s3$=a$:rs=4:return
1360 if rs=4 and left$(a$,3)="hq " then gosub 1390:return
1370 rs=0:gosub 800:if a$<>"" then gosub 1450:gosub 1460
1380 return
1390 rs=0:sc$=a$:for sx=0 to 2
1395 bx=1+11*sx:ow$(sx)="":en$(sx)=mid$(s3$,bx+4,6)
1400 for ix=0 to 2:u$=mid$(s1$,bx+3*ix,3):gosub 1430:next
1410 for ix=0 to 2:u$=mid$(s2$,bx+3*ix,3):gosub 1430:next
1420 next sx:gosub 1150:gosub 1460:return
1430 if left$(u$,1)<>" " and left$(u$,1)<>"-" then ow$(sx)=ow$(sx)+u$
1440 return
1450 for iy=0 to 6:ev$(iy)=ev$(iy+1):next:ev$(7)=left$(a$,39)
1452 if len(a$)<=39 then return
1454 a$=mid$(a$,40):goto 1450
1460 print ho$;left$(dn$,14);wh$;
1470 for iy=0 to 7:print left$(ev$(iy)+sp$,39):next
1480 print sp$:print sp$:print sp$;ho$;dn$;cy$;:return
1490 poke 53280,bd:poke 53281,bg:poke 646,tc:print chr$(147):end
1500 data "##########","  ######","       ######"
1510 data "#########","    ####","    ##  #####"
1520 data "#######","     ##","      #######"
1530 data "######","","       ######"
1540 data "#####","","      #  ####"
1550 data "######","","          ###"
1560 data "   ###","","          ###"
1570 data "    ##","","        #####"
1580 data " ###","","       ######"
1590 data "  ######","","        #####"
1600 poke 54276,8:poke 54272,0:poke 54273,45:poke 54277,0:poke 54278,240
1605 poke 54296,15:poke 54276,17:be=ti
1610 dt=ti-be:if dt<0 then dt=dt+5184000
1615 if dt<5 then 1610
1620 poke 54276,0:poke 54296,0:return
1700 rem finish the old match on new or quit
1710 if s$="" then 1740
1720 q$=pf$+s$+":scopr:quit":gosub 2100
1740 s$="":pf$="":return
1800 rem check service version and pair if required
1805 q$="scopr:version":gosub 2100:if er<>0 then 2040
1808 if r$="scopr:version:1" then return
1810 if r$<>"scopr:version:2" then 2010
1815 q$="scopr:pair":gosub 2100:if er<>0 then 2040
1820 if r$="err:busy" then a$="server busy. type new to retry":goto 2050
1825 if len(r$)<>44 or left$(r$,5)<>"pair:" then 2030
1830 if mid$(r$,38,1)<>":" then 2030
1835 pi$=mid$(r$,6,32):pc$=right$(r$,6)
1840 for i=1 to 6:z=asc(mid$(pc$,i,1)):if z<48 or z>57 then 2030
1845 next
1850 a$="open this address in lowercase:":gosub 1300
1855 a$="https://score.superjetgame.com/play":gosub 1300
1860 a$="your code: "+pc$:gosub 1300:gosub 1460
1865 rem wait three seconds between polls. q cancels locally
1870 pt=ti
1875 get k$:if k$="q" then a$="cancelled. type new to retry":goto 2050
1880 dt=ti-pt:if dt<0 then dt=dt+5184000
1885 if dt<180 then 1875
1890 q$="scopr:check:"+pi$:gosub 2100:if er<>0 then 2040
1895 if r$="wait" then 1870
1900 if r$="err:missing" then a$="code expired. type new to retry":goto 2050
1905 if len(r$)<>35 or left$(r$,3)<>"ok:" then 2030
1910 pf$=mid$(r$,4)+":":pi$="":pc$="":return
2010 if left$(r$,14)<>"scopr:version:" then 2030
2015 a$="protocol mismatch":gosub 1300
2020 a$="download a new scopr disk image":goto 2050
2030 a$="unexpected pairing reply":goto 2050
2040 a$="scopr link error. type new to retry"
2050 pi$="":pc$="":gosub 1300:er=1:return
2100 rem short request. release socket while the player uses a browser
2110 sys 49155:er=peek(51712):if er<>0 then return
2120 gosub 700:sys 49158:return
2200 a$="carrier advances only to s2":gosub 1300
2205 a$="build uuid":gosub 1300
2210 a$=bu$:gosub 1300:return
