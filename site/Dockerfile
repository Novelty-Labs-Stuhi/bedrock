FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html bg.jpg icon.png demo.json /usr/share/nginx/html/
COPY app /usr/share/nginx/html/app
COPY shots /usr/share/nginx/html/shots
EXPOSE 8080
