"""Verify a real helper exits with stdin open and its TCP listener closes."""
import json,subprocess,socket,sys,urllib.parse,select
p=subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
try:
    p.stdin.write('{"action":"receive"}\n')
    p.stdin.flush()
    assert select.select([p.stdout],[],[],6)[0]
    msg=json.loads(p.stdout.readline())
    addr=urllib.parse.urlsplit(msg['url'])
    with socket.create_connection((addr.hostname,addr.port),timeout=2): pass
    if len(sys.argv)==2:
        p.stdin.write('{"action":"stop"}\n')
        p.stdin.flush()
    assert select.select([p.stdout],[],[],6)[0]
    assert json.loads(p.stdout.readline())['type']=='close'
    p.stdin.close()
    p.stdin=None
    assert p.wait(timeout=3)==0
    with socket.socket() as sock:
        sock.settimeout(1)
        assert sock.connect_ex((addr.hostname,addr.port))!=0
    print('Process exited, port closed')
finally:
    if p.poll() is None:p.terminate()
    p.communicate(timeout=3)
