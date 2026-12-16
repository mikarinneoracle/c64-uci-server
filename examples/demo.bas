10 rem c64 ultimate uci two-way demo
20 rem load"*",8 then run from the demo disk
30 if peek(49152)<>76 then load"net-lib",8,1
40 if peek(49164)<>76 then load"net-lib",8,1
100 sys 49152
110 if peek(51712)<>0 then goto 900
190 rem edit line 200 to use your own server address and tcp port
200 h$="129.146.30.108":pt=19832
210 if h$="" then input "server ip or host";h$
220 if len(h$)<1 or len(h$)>63 then print "bad server address":end
230 if pt<1 or pt>65535 then print "bad server port":end
240 poke 51714,0
250 poke 51715,pt-256*int(pt/256):poke 51716,int(pt/256)
260 poke 51719,len(h$)
270 for i=1 to len(h$):poke 51727+i,asc(mid$(h$,i,1)):next
290 print:print "server ";h$;":";mid$(str$(pt),2)
300 print:print "type quit to end"
310 m$="":input "message: ";m$
320 if m$="quit" then end
330 if m$="" then m$="hello from c64"
340 if len(m$)>126 then print "max 126 characters":goto 310
350 sys 49155
360 if peek(51712)<>0 then goto 900
400 poke 51717,len(m$)
410 for i=1 to len(m$):poke 51967+i,asc(mid$(m$,i,1)):next
420 sys 49161
430 if peek(51712)<>0 then goto 900
500 bt=ti
510 dt=ti-bt:if dt<0 then dt=dt+5184000
520 if dt>600 then goto 900
530 sys 49164:er=peek(51712)
540 if er=1 then goto 510
550 if er=128 then print "bad crc, retry message":goto 650
560 if er<>0 then goto 900
570 rl=peek(51718)
580 for i=0 to rl-1:print chr$(peek(52224+i));:next
590 print
650 sys 49158
660 if peek(51712)<>0 then goto 910
670 goto 310
900 sys 49158
910 print "no uci / offline":end
